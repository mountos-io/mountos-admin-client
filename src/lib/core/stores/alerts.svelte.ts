import type { ServiceAlert, AlertListOptions } from '#lib/core/api/types.js'
import { api } from './client.svelte'
import { showWarningToast } from '#lib/core/utils/toast.js'
import { playNotificationBeep } from '#lib/core/utils/sound.js'
import { createActivePoll, type ActivePoll } from '#lib/core/utils/activePoll.js'
import { usePreferences } from '#lib/stores/preferences.svelte.js'
import { errorText } from '#lib/core/utils/message.js'

const POLL_INTERVAL = 60_000
const DISPLAY_PAGE_SIZE = 20
const DEFAULT_SINCE = '3d'

export const TIME_RANGES = [
  { value: '30m', label: '30 min', ms: 30 * 60_000 },
  { value: '1h', label: '1 hour', ms: 60 * 60_000 },
  { value: '3h', label: '3 hours', ms: 3 * 60 * 60_000 },
  { value: '6h', label: '6 hours', ms: 6 * 60 * 60_000 },
  { value: '12h', label: '12 hours', ms: 12 * 60 * 60_000 },
  { value: '1d', label: '1 day', ms: 24 * 60 * 60_000 },
  { value: '3d', label: '3 days', ms: 3 * 24 * 60 * 60_000 },
  { value: '1w', label: '1 week', ms: 7 * 24 * 60 * 60_000 },
  { value: '2w', label: '2 weeks', ms: 14 * 24 * 60 * 60_000 },
  { value: 'all', label: 'All', ms: 0 },
] as const

export const SEVERITY_LABELS: Record<number, string> = { 0: 'Info', 1: 'Warning', 2: 'Critical' }
export const CATEGORIES = ['vault', 'db', 'license', 'config', 'quota', 'distribution', 'health', 'backpressure'] as const

const prefs = usePreferences()

let activeCount = $state(0)
let recentCount = $state(0)
let infoCount = $state(0)
let warningCount = $state(0)
let criticalCount = $state(0)
// The counts are facts only after an answer, and only while the last request did not fail.
let countLoaded = $state(false)
let countError = $state('')

let alerts = $state<ServiceAlert[]>([])
let loading = $state(false)
let error = $state<string | null>(null)
let totalAlerts = $state(0)
let totalPages = $state(0)
let hasNewAlert = $state(false)
let lastKnownRecentCount = 0
let poll: ActivePoll | null = null
let pollCtrl: AbortController | null = null
let fetchCtrl: AbortController | null = null

let severityFilter = $state<number | undefined>(undefined)
let categoryFilter = $state('')
let sinceFilter = $state(DEFAULT_SINCE)
let activeFilter = $state(false)
let page = $state(1)

function sinceToISO(value: string): string | undefined {
  const range = TIME_RANGES.find(r => r.value === value)
  if (!range || range.ms === 0) return undefined
  return new Date(Date.now() - range.ms).toISOString()
}

async function fetchCount(signal?: AbortSignal) {
  try {
    const res = await api.alerts.count(signal)
    if (activeCount !== res.active) activeCount = res.active
    if (infoCount !== res.infoCount) infoCount = res.infoCount
    if (warningCount !== res.warningCount) warningCount = res.warningCount
    if (criticalCount !== res.criticalCount) criticalCount = res.criticalCount

    if (res.recent > lastKnownRecentCount && lastKnownRecentCount > 0) {
      hasNewAlert = true
      const diff = res.recent - lastKnownRecentCount
      showWarningToast(`${diff} new alert${diff > 1 ? 's' : ''} detected`)
      if (prefs.alertSound) playNotificationBeep()
    }
    if (recentCount !== res.recent) recentCount = res.recent
    lastKnownRecentCount = res.recent
    countLoaded = true
    countError = ''
  } catch (e) {
    if ((e as Error).name === 'AbortError') return
    countError = errorText(e, 'Failed to load the alert count')
  }
}

function startPolling() {
  if (poll) return
  pollCtrl?.abort()
  lastKnownRecentCount = 0
  pollCtrl = new AbortController()
  poll = createActivePoll(() => fetchCount(pollCtrl!.signal), POLL_INTERVAL)
  poll.start()
  // The poll waits for focus. A page that opens without focus still gets its first count.
  if (!document.hasFocus() || document.hidden) void fetchCount(pollCtrl.signal)
}

function stopPolling() {
  poll?.stop()
  poll = null
  pollCtrl?.abort()
  pollCtrl = null
  fetchCtrl?.abort()
  fetchCtrl = null
}

async function fetchAlerts() {
  fetchCtrl?.abort()
  const ctrl = fetchCtrl = new AbortController()
  loading = true
  error = null

  const opts: AlertListOptions = {
    active: activeFilter,
    severity: severityFilter,
    category: categoryFilter || undefined,
    since: sinceToISO(sinceFilter),
    page,
    limit: DISPLAY_PAGE_SIZE,
  }

  try {
    const res = await api.alerts.list(opts, ctrl.signal)
    alerts = res.items
    totalAlerts = res.pagination.total
    totalPages = res.pagination.totalPages
  } catch (e) {
    if ((e as Error).name === 'AbortError') return
    error = errorText(e, 'Failed to load alerts')
  } finally {
    if (fetchCtrl === ctrl) loading = false
  }
}

async function resolveAlert(alertId: string) {
  await api.alerts.resolve(alertId)
  await Promise.all([fetchAlerts(), fetchCount(pollCtrl?.signal)])
}

function markSeen() {
  hasNewAlert = false
}

function clearFilters() {
  severityFilter = undefined
  categoryFilter = ''
  sinceFilter = DEFAULT_SINCE
  activeFilter = false
  page = 1
  fetchAlerts()
}

function resetPage() { page = 1 }

function reset() {
  stopPolling()
  alerts = []
  activeCount = 0
  recentCount = 0
  infoCount = 0
  warningCount = 0
  criticalCount = 0
  countLoaded = false
  countError = ''
  loading = false
  error = null
  totalAlerts = 0
  totalPages = 0
  hasNewAlert = false
  lastKnownRecentCount = 0
  severityFilter = undefined
  categoryFilter = ''
  sinceFilter = DEFAULT_SINCE
  activeFilter = false
  page = 1
}

export function useAlerts() {
  return {
    get activeCount() { return activeCount },
    get recentCount() { return recentCount },
    get infoCount() { return infoCount },
    get warningCount() { return warningCount },
    get criticalCount() { return criticalCount },
    get countLoaded() { return countLoaded },
    get countError() { return countError },
    get alerts() { return alerts },
    get loading() { return loading },
    get error() { return error },
    get totalAlerts() { return totalAlerts },
    get totalPages() { return totalPages },
    get hasNewAlert() { return hasNewAlert },
    get page() { return page },

    get severityFilter() { return severityFilter },
    get categoryFilter() { return categoryFilter },
    get sinceFilter() { return sinceFilter },
    get activeFilter() { return activeFilter },

    setSeverityFilter(v: number | undefined) { severityFilter = v; resetPage(); fetchAlerts() },
    setCategoryFilter(v: string) { categoryFilter = v; resetPage(); fetchAlerts() },
    setSinceFilter(v: string) { sinceFilter = v; resetPage(); fetchAlerts() },
    setActiveFilter(v: boolean) { activeFilter = v; resetPage(); fetchAlerts() },
    setPage(p: number) { page = p; fetchAlerts() },

    startPolling,
    stopPolling,
    fetchAlerts,
    fetchCount,
    resolveAlert,
    markSeen,
    clearFilters,
    reset,
  }
}
