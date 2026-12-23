import type { GCWorkerEvent, GCWorkerEventListOptions, GCWorkerEventBucket } from '#lib/core/api/types.js'
import { api } from './client.svelte'
import { TIME_RANGES } from './alerts.svelte'
import { readCached, writeCached } from '#lib/core/utils/cache.js'
import { errorText } from '#lib/core/utils/message.js'

export type { GCWorkerEvent, GCWorkerEventBucket }

const DISPLAY_PAGE_SIZE = 20
export const DEFAULT_SINCE = '3d'

// Target ~70 buckets across the visible window: enough resolution to see
// shape, few enough to stay readable as bars. Clamped to the backend's
// [60s, 1d] range so a very short or very long window doesn't request a
// degenerate bucket width.
const TARGET_BUCKET_COUNT = 70
const MIN_BUCKET_SECONDS = 60
const MAX_BUCKET_SECONDS = 86_400
// 'all' (unbounded) has no fixed window to size buckets against; assume a
// generous 30-day span so buckets stay coarse rather than defaulting to the
// 60s floor and requesting tens of thousands of empty buckets.
const UNBOUNDED_ASSUMED_WINDOW_MS = 30 * 86_400_000

// The cache key folds in the node's reported gcserv binaryVersion, so a real
// gcserv upgrade (the only thing that changes the goal set) busts the cache
// immediately. This TTL is only the fallback for when binaryVersion is
// unavailable, kept short since it's then the sole staleness guard.
const GOALS_CACHE_TTL_MS = 3 * 60 * 60 * 1000

function sinceToISO(value: string): string | undefined {
  const range = TIME_RANGES.find(r => r.value === value)
  if (!range || range.ms === 0) return undefined
  return new Date(Date.now() - range.ms).toISOString()
}

function sinceToMs(value: string): number | undefined {
  const range = TIME_RANGES.find(r => r.value === value)
  if (!range || range.ms === 0) return undefined
  return range.ms
}

function bucketSecondsFor(windowMs: number | undefined): number {
  const ms = windowMs ?? UNBOUNDED_ASSUMED_WINDOW_MS
  const raw = Math.round(ms / TARGET_BUCKET_COUNT / 1000)
  return Math.min(MAX_BUCKET_SECONDS, Math.max(MIN_BUCKET_SECONDS, raw))
}

// useGCWorkerEvents mirrors useRegionAlerts' shape (filter state + page-based
// fetch), minus the active-count polling badge region alerts need but this
// feature doesn't. getNodeId scopes the view to a specific gcserv instance
// (fixed context on a per-node detail page); goal and volume (sid) are real
// user-settable filters, matching the per-instance + per-volume filtering
// this feature exists to provide.
export function useGCWorkerEvents(
  getRegionId: () => number,
  getNodeId?: () => string | undefined,
  getBinaryVersion?: () => number | null | undefined,
) {
  let events = $state<GCWorkerEvent[]>([])
  let loading = $state(false)
  let error = $state<string | null>(null)
  let totalEvents = $state(0)
  let totalPages = $state(0)
  let fetchCtrl: AbortController | null = null

  let histogram = $state<GCWorkerEventBucket[]>([])
  let histogramLoading = $state(false)
  let histogramError = $state('')
  let histogramBucketSeconds = $state(bucketSecondsFor(undefined))
  let histogramCtrl: AbortController | null = null

  // Real, observed goal values for the filter combobox, fetched once per
  // node (unscoped by time, so it doesn't need to re-fetch when since/goal/
  // sid change), not folded into fetchAll()/debouncedFetchAll().
  let knownGoals = $state<string[]>([])
  let goalsLoading = $state(false)
  let goalsError = $state('')
  let goalsCtrl: AbortController | null = null

  let goalFilter = $state('')
  let sidFilter = $state<number | undefined>(undefined)
  let sinceFilter = $state(DEFAULT_SINCE)
  let page = $state(1)

  // goal/sid are typed live (per-keystroke via oninput); debounce their fetch
  // the same way sessions.svelte.ts's search box does, so typing doesn't fire
  // a request per character. Hand-rolled (not $lib/utils' debounce) so reset()
  // can cancel a pending call. A stale timer surviving a node/region switch
  // would otherwise fire against the NEW getRegionId()/getNodeId() later and
  // abort whatever fetch that switch already started.
  let debounceTimer: ReturnType<typeof setTimeout> | null = null

  function cancelDebounce() {
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null }
  }

  function debouncedFetchAll() {
    cancelDebounce()
    debounceTimer = setTimeout(() => { debounceTimer = null; fetchEvents(); fetchHistogram() }, 250)
  }

  function fetchAll() {
    fetchEvents()
    fetchHistogram()
  }

  async function fetchEvents() {
    const regionId = getRegionId()
    if (!regionId) return
    fetchCtrl?.abort()
    const ctrl = fetchCtrl = new AbortController()
    loading = true
    error = null

    const opts: GCWorkerEventListOptions = {
      nodeId: getNodeId?.(),
      goal: goalFilter || undefined,
      sid: sidFilter,
      since: sinceToISO(sinceFilter),
      page,
      limit: DISPLAY_PAGE_SIZE,
    }

    try {
      const res = await api.gcWorkerEvents.list(regionId, opts, ctrl.signal)
      events = res.items
      totalEvents = res.pagination.total
      totalPages = res.pagination.totalPages
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
      error = errorText(e, 'Failed to load gc worker events')
    } finally {
      if (fetchCtrl === ctrl) loading = false
    }
  }

  // Buckets counts per goal instead of returning raw rows, so the density
  // chart stays a fixed-cost fetch (bounded by bucket count) regardless of
  // how many raw events fall in the window, unlike fetchEvents(), which is
  // one page of DISPLAY_PAGE_SIZE and can silently under-represent a busy
  // window/goal.
  async function fetchHistogram() {
    const regionId = getRegionId()
    if (!regionId) return
    histogramCtrl?.abort()
    const ctrl = histogramCtrl = new AbortController()
    histogramLoading = true
    histogramError = ''

    const bucketSeconds = bucketSecondsFor(sinceToMs(sinceFilter))
    try {
      const res = await api.gcWorkerEvents.histogram(
        regionId,
        getNodeId?.(),
        goalFilter || undefined,
        sidFilter,
        undefined,
        sinceToISO(sinceFilter),
        bucketSeconds,
        ctrl.signal,
      )
      histogram = res.buckets
      histogramBucketSeconds = bucketSeconds
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
      if (histogramCtrl !== ctrl) return
      histogram = []
      histogramError = errorText(e, 'Failed to load the event density')
    } finally {
      if (histogramCtrl === ctrl) histogramLoading = false
    }
  }

  // Backs the goal-filter combobox with real, observed values instead of a
  // free-text box hoping for an exact match against gcserv's internal goal
  // constants (not reflected anywhere queryable outside the event rows
  // themselves). Cached in localStorage, keyed by the node's reported
  // binaryVersion so a real gcserv upgrade (the only thing that actually
  // changes the goal set) busts the cache immediately; GOALS_CACHE_TTL_MS is
  // just a fallback for when binaryVersion isn't available.
  async function fetchGoals() {
    const regionId = getRegionId()
    if (!regionId) return
    const nodeId = getNodeId?.()
    const binaryVersion = getBinaryVersion?.()
    const cacheKey = `mountos.gcWorkerEventGoals.${regionId}.${nodeId ?? 'all'}.${binaryVersion ?? 'unknown'}`

    const cached = readCached<string[]>(cacheKey, GOALS_CACHE_TTL_MS)
    if (cached) {
      knownGoals = cached
      return
    }

    goalsCtrl?.abort()
    const ctrl = goalsCtrl = new AbortController()
    goalsLoading = true
    goalsError = ''
    try {
      const res = await api.gcWorkerEvents.goals(regionId, nodeId, ctrl.signal)
      knownGoals = res.goals
      writeCached(cacheKey, res.goals)
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
      if (goalsCtrl !== ctrl) return
      knownGoals = []
      goalsError = errorText(e, 'Failed to load the goals')
    } finally {
      if (goalsCtrl === ctrl) goalsLoading = false
    }
  }

  function clearFilters() {
    cancelDebounce()
    goalFilter = ''
    sidFilter = undefined
    sinceFilter = DEFAULT_SINCE
    page = 1
    fetchAll()
  }

  function reset() {
    cancelDebounce()
    fetchCtrl?.abort()
    fetchCtrl = null
    histogramCtrl?.abort()
    histogramCtrl = null
    goalsCtrl?.abort()
    goalsCtrl = null
    events = []
    loading = false
    error = null
    totalEvents = 0
    totalPages = 0
    histogram = []
    histogramLoading = false
    histogramError = ''
    knownGoals = []
    goalsLoading = false
    goalsError = ''
    goalFilter = ''
    sidFilter = undefined
    sinceFilter = DEFAULT_SINCE
    page = 1
  }

  return {
    get events() { return events },
    get loading() { return loading },
    get error() { return error },
    get totalEvents() { return totalEvents },
    get totalPages() { return totalPages },
    get page() { return page },

    get histogram() { return histogram },
    get histogramLoading() { return histogramLoading },
    get histogramError() { return histogramError },
    get histogramBucketSeconds() { return histogramBucketSeconds },

    get knownGoals() { return knownGoals },
    get goalsLoading() { return goalsLoading },
    get goalsError() { return goalsError },

    get goalFilter() { return goalFilter },
    get sidFilter() { return sidFilter },
    get sinceFilter() { return sinceFilter },
    get sinceRangeMs() { return sinceToMs(sinceFilter) },

    setGoalFilter(v: string) { goalFilter = v; page = 1; debouncedFetchAll() },
    setSidFilter(v: number | undefined) { sidFilter = v; page = 1; debouncedFetchAll() },
    setSinceFilter(v: string) { sinceFilter = v; page = 1; fetchAll() },
    setPage(p: number) { page = p; fetchEvents() },

    fetchEvents: fetchAll,
    fetchHistogram,
    fetchGoals,
    clearFilters,
    reset,
  }
}
