<script lang="ts">
  import { Button } from '#lib/components/ui/button/index.js'
  import { Card, CardContent, CardHeader, CardTitle } from '#lib/components/ui/card/index.js'
  import { Skeleton } from '#lib/components/ui/skeleton/index.js'
  import TextTooltip from '#lib/components/shared/TextTooltip.svelte'
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert'
  import { formatBytes } from '#lib/core/utils/format.js'
  import type { NodeStatsSample } from '#lib/core/api/types.js'

  let { samples, intervalMs, cpuCores = 0, loading = false, error = '' }: {
    samples: NodeStatsSample[]
    intervalMs: number
    cpuCores?: number
    loading?: boolean
    error?: string
  } = $props()

  const hasDiskUsage = $derived(samples.some(s => (s.diskTotalBytes ?? 0) > 0))
  // DB metrics only arrive from DB-backed services.
  const hasDB = $derived(samples.some(s => (s.dbConnsMax ?? 0) > 0))
  const hasDBDispatcher = $derived(samples.some(s => (s.dbDispatchLaneCap ?? 0) > 0))
  const dbConnsMax = $derived(Math.max(0, ...samples.map(s => s.dbConnsMax ?? 0)))
  const dispatchLaneCap = $derived(Math.max(0, ...samples.map(s => s.dbDispatchLaneCap ?? 0)))
  const latestSample = $derived(samples.length > 0 ? samples[samples.length - 1] : null)
  const intervalLabel = $derived(intervalMs > 0 ? `${Math.round(intervalMs / 1000)}s` : '')

  function fmtLatencyUs(v: number): string {
    return v >= 1000 ? `${(v / 1000).toFixed(2)}ms` : `${Math.round(v)}µs`
  }

  // Load average normalized to core count reads as % of CPU capacity, which
  // is comparable across nodes; raw load is only a fallback when the core
  // count is not reported.
  const normalizeLoad = $derived(cpuCores > 0)
  function loadVal(v: number): number {
    return normalizeLoad ? (v / cpuCores) * 100 : v
  }

  // Plot-only viewBox; axis labels render as HTML around the SVG so they
  // keep a fixed pixel size at every viewport width.
  const W = 560
  const H = 150
  const PX = 4
  const PY = 5
  const PW = W - PX * 2
  const PH = H - PY * 2

  function bounds(...serieses: number[][]): [number, number] {
    const all = serieses.flat()
    if (all.length === 0) return [0, 1]
    let min = Math.min(...all, 0)
    let max = Math.max(...all, 1)
    if (min === max) max = min + 1
    return [min, max]
  }

  function xFor(i: number, len: number): number {
    const stepX = len > 1 ? PW / (len - 1) : 0
    return PX + i * stepX
  }

  function yFor(v: number, min: number, max: number): number {
    return PY + PH - ((v - min) / (max - min)) * PH
  }

  function pathFor(values: number[], min: number, max: number): string {
    if (values.length === 0) return ''
    return values
      .map((v, i) => `${i === 0 ? 'M' : 'L'}${xFor(i, values.length).toFixed(1)},${yFor(v, min, max).toFixed(1)}`)
      .join(' ')
  }

  // Closes an already-built line path down to the plot base, so the line
  // path string is only constructed once per series.
  function areaFor(line: string, len: number): string {
    if (!line) return ''
    const base = (PY + PH).toFixed(1)
    return `${line} L${xFor(len - 1, len).toFixed(1)},${base} L${PX},${base} Z`
  }

  // All tiles have the same width. The label row is 1.25rem high, so 6.4 rows
  // are the 8rem that a time label needs at each font size.
  let plotWidth = $state(0)
  let labelRow = $state(20)
  const maxTicks = $derived(Math.min(4, Math.max(1, Math.floor(plotWidth / (labelRow * 6.4)))))
  // A plot that is too short for three values shows the highest and the lowest.
  const middleValue = $derived((plotWidth / W) * (PH / 2) >= labelRow * 0.8)
  function xTickIndexes(len: number): number[] {
    if (len === 0) return []
    const count = Math.min(maxTicks, len)
    const idxs = Array.from({ length: count }, (_, k) => Math.round((k * (len - 1)) / Math.max(1, count - 1)))
    return [...new Set(idxs)]
  }

  // Per-tile disabled-series sets, keyed by tile id, same show/hide-by-legend
  // interaction as VolumeSizeHistoryChart's series chips.
  let disabledByTile = $state<Map<string, Set<string>>>(new Map())
  function toggleSeries(tile: string, label: string) {
    const next = new Map(disabledByTile)
    const set = new Set(next.get(tile) ?? [])
    if (set.has(label)) set.delete(label); else set.add(label)
    next.set(tile, set)
    disabledByTile = next
  }

  // Whole-tile focus filter: hiding down to one or two metrics fills the
  // grid with just those for easier at-a-glance debugging. Hiding the last
  // remaining tile would leave an empty grid, so that action resets back to
  // "all visible" instead.
  let hiddenTiles = $state<Set<string>>(new Set())
  function toggleTile(tile: string) {
    const next = new Set(hiddenTiles)
    if (next.has(tile)) {
      next.delete(tile)
    } else {
      next.add(tile)
      if (next.size >= tiles.length) next.clear()
    }
    hiddenTiles = next
  }
  function selectAllTiles() {
    hiddenTiles = new Set()
  }
  // Inverts the current focus: whatever's visible hides, whatever's hidden
  // shows. Only reachable once something is already hidden (see disabled
  // state below), so it can never invert down to "everything hidden" and
  // trip the reset-to-all-visible safety net in toggleTile.
  function invertTiles() {
    const next = new Set<string>()
    for (const t of tiles) {
      if (!hiddenTiles.has(t.tile)) next.add(t.tile)
    }
    hiddenTiles = next
  }

  // Portal the summary panel to document.body so `position: fixed` resolves
  // to the viewport (scroll-safe) instead of any positioned ancestor.
  function portal(node: Element) {
    document.body.appendChild(node)
    return {
      destroy() {
        if (node.parentNode) node.parentNode.removeChild(node)
      },
    }
  }

  // sharedIndex drives the crosshair AND the value tooltip on EVERY tile at
  // once, so hovering any chart lines the same instant up across all metrics.
  let sharedIndex = $state<number | null>(null)
  let touchDismissTimer: ReturnType<typeof setTimeout> | undefined

  function indexFromClientX(clientX: number, rect: DOMRect): number {
    const px = ((clientX - rect.left) / rect.width) * W
    const ratio = Math.min(1, Math.max(0, (px - PX) / PW))
    return Math.round(ratio * (samples.length - 1))
  }
  function onMove(e: MouseEvent, tile: string) {
    if (samples.length === 0) return
    const svg = e.currentTarget as SVGSVGElement
    const rect = svg.getBoundingClientRect()
    sharedIndex = indexFromClientX(e.clientX, rect)
    activeTile = tile
    anchorSvg = svg
    updateTether(rect)
    showCrumb(e.clientX, e.clientY)
  }
  function onLeave() {
    sharedIndex = null
    activeTile = null
    anchorSvg = null
    tetherFrom = null
    crumb = null
  }
  // Touch: same crosshair, kept visible briefly after lift-off so a tap
  // (rather than hover) still gives the reader time to see the values.
  // touch-action: pan-y on the SVG keeps vertical swipes scrolling the page
  // while horizontal drags drive the crosshair (Svelte's delegated touch
  // handlers are passive, so preventDefault is not an option here).
  function onTouch(e: TouchEvent, tile: string) {
    if (samples.length === 0 || e.touches.length === 0) return
    clearTimeout(touchDismissTimer)
    const touch = e.touches[0]
    const svg = e.currentTarget as SVGSVGElement
    const rect = svg.getBoundingClientRect()
    sharedIndex = indexFromClientX(touch.clientX, rect)
    activeTile = tile
    anchorSvg = svg
    updateTether(rect)
    showCrumb(touch.clientX, touch.clientY)
  }
  function onTouchEnd() {
    clearTimeout(touchDismissTimer)
    touchDismissTimer = setTimeout(onLeave, 1500)
  }
  // Keyboard: focused charts step the shared crosshair through samples, so
  // the same cross-tile correlation works without a pointer.
  function onKey(e: KeyboardEvent, tile: string) {
    if (samples.length === 0) return
    if (e.key === 'Escape') {
      onLeave()
      return
    }
    const last = samples.length - 1
    let idx = sharedIndex ?? last
    if (e.key === 'ArrowLeft') idx = Math.max(0, idx - 1)
    else if (e.key === 'ArrowRight') idx = Math.min(last, idx + 1)
    else if (e.key === 'Home') idx = 0
    else if (e.key === 'End') idx = last
    else return
    e.preventDefault()
    sharedIndex = idx
    activeTile = tile
    anchorSvg = e.currentTarget as SVGSVGElement
    updateTether()
  }

  const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  function timeLabel(ms: number): string {
    return timeFmt.format(ms)
  }

  function latestValueTooltip(tile: string, title: string, label: string, value: string): string {
    const sampledAt = latestSample ? ` at ${timeLabel(latestSample.timestampMs)}` : ''
    if (tile === 'db-qps') {
      const window = intervalLabel ? `most recent ${intervalLabel} sampling interval` : 'most recent sampling interval'
      return `Latest ${title}: ${value}, calculated from the query-count change during the ${window}${sampledAt}. This is not an average over the full visible chart.`
    }
    const series = label ? ` ${label}` : ''
    return `Latest ${title}${series} value: ${value}${sampledAt}. This is the newest plotted sample, not an average over the full visible chart.`
  }
  // Formatted once per samples arrival; tooltips on every tile re-read these
  // at pointer-move frequency while hovering.
  const timeLabels = $derived(samples.map(s => timeLabel(s.timestampMs)))

  // Screen-reader text alternative: the SVG paths are invisible to AT, so
  // summarise the visible series' range up front (matches VolumeSizeHistoryChart).
  function srSummary(
    title: string,
    series: { label: string; values: number[] }[],
    fmt: (v: number) => string,
  ): string {
    if (samples.length === 0) return `${title}: no data yet.`
    if (series.length === 0) return `${title}: all series hidden.`
    const first = samples[0], last = samples[samples.length - 1]
    const parts = series.map(s => {
      const vals = s.values
      const lo = Math.min(...vals), hi = Math.max(...vals)
      return `${s.label} ranges from ${fmt(lo)} to ${fmt(hi)}, latest ${fmt(vals[vals.length - 1])}`
    })
    return `${title} from ${timeLabel(first.timestampMs)} to ${timeLabel(last.timestampMs)}, ${samples.length} samples. ${parts.join('. ')}. Use the left and right arrow keys to step through samples.`
  }

  type TileSeries = { label: string; color: string; values: number[] }
  type TileDef = {
    tile: string
    title: string
    unit: string
    series: TileSeries[]
    fmt: (v: number) => string
    ceiling?: { label: string; value: number } | null
    extra?: { label: string; value: string }[]
  }

  // Single source of truth for the 8-9 metric tiles: drives both the grid
  // (chartTile calls below) and the all-metrics summary panel, so the two
  // views can never drift out of sync.
  const tiles = $derived<TileDef[]>([
    {
      tile: 'cpu', title: 'CPU Load', unit: normalizeLoad ? `% of ${cpuCores} cores` : 'load avg',
      series: [
        { label: '1m', color: 'var(--fork-0)', values: samples.map(s => loadVal(s.loadAvg1)) },
        { label: '5m', color: 'var(--fork-1)', values: samples.map(s => loadVal(s.loadAvg5)) },
        { label: '15m', color: 'var(--fork-2)', values: samples.map(s => loadVal(s.loadAvg15)) },
      ],
      fmt: normalizeLoad ? (v: number) => `${v.toFixed(1)}%` : (v: number) => v.toFixed(2),
    },
    {
      tile: 'mem', title: 'Memory Usage', unit: '% used',
      series: [{ label: 'used', color: 'var(--fork-0)', values: samples.map(s => s.memUsage * 100) }],
      fmt: (v: number) => `${v.toFixed(1)}%`,
    },
    {
      tile: 'net', title: 'Network Throughput', unit: 'bytes/s',
      series: [
        { label: 'rx', color: 'var(--fork-0)', values: samples.map(s => s.netRxBytesPerSec) },
        { label: 'tx', color: 'var(--fork-1)', values: samples.map(s => s.netTxBytesPerSec) },
      ],
      fmt: (v: number) => `${formatBytes(v)}/s`,
    },
    {
      tile: 'iops', title: 'Disk IOPS', unit: 'ops/s',
      series: [
        { label: 'read', color: 'var(--fork-0)', values: samples.map(s => s.readIops) },
        { label: 'write', color: 'var(--fork-1)', values: samples.map(s => s.writeIops) },
      ],
      fmt: (v: number) => Math.ceil(v).toString(),
    },
    ...(hasDiskUsage ? [{
      tile: 'disk', title: 'Disk Usage', unit: '% used',
      series: [{
        label: 'used', color: 'var(--fork-0)',
        values: samples.map(s => (s.diskTotalBytes ?? 0) > 0 ? (100 * (s.diskUsedBytes ?? 0)) / (s.diskTotalBytes ?? 1) : 0),
      }],
      fmt: (v: number) => `${v.toFixed(1)}%`,
    }] : []),
    {
      tile: 'procs', title: 'Process Count', unit: 'count',
      series: [{ label: 'processes', color: 'var(--fork-0)', values: samples.map(s => s.processCount) }],
      fmt: (v: number) => Math.round(v).toString(),
    },
    ...(hasDB ? [
      {
        tile: 'db-latency', title: 'DB Latency', unit: 'decayed avg',
        series: [
          { label: '1m', color: 'var(--fork-0)', values: samples.map(s => s.dbLatency1mUs ?? 0) },
          { label: '5m', color: 'var(--fork-1)', values: samples.map(s => s.dbLatency5mUs ?? 0) },
          { label: '15m', color: 'var(--fork-2)', values: samples.map(s => s.dbLatency15mUs ?? 0) },
        ],
        fmt: fmtLatencyUs,
      },
      {
        tile: 'db-qps', title: 'DB Throughput', unit: 'queries/s',
        series: [{ label: 'queries', color: 'var(--fork-0)', values: samples.map(s => s.dbQueriesPerSec ?? 0) }],
        fmt: (v: number) => v >= 100 ? Math.round(v).toString() : v.toFixed(1),
      },
      {
        tile: 'db-conns', title: 'DB Connections', unit: 'decayed interval peak',
        series: [
          { label: '1m', color: 'var(--fork-0)', values: samples.map(s => s.dbConnsInUse1m ?? 0) },
          { label: '5m', color: 'var(--fork-1)', values: samples.map(s => s.dbConnsInUse5m ?? 0) },
          { label: '15m', color: 'var(--fork-2)', values: samples.map(s => s.dbConnsInUse15m ?? 0) },
        ],
        fmt: (v: number) => Math.round(v).toString(),
        ceiling: { label: 'max', value: dbConnsMax },
        extra: [
          { label: 'in use', value: String(latestSample?.dbConnsInUse ?? 0) },
          { label: 'idle', value: String(latestSample?.dbConnsIdle ?? 0) },
          { label: 'free', value: String(latestSample?.dbConnsFree ?? 0) },
        ],
      },
    ] : []),
    ...(hasDBDispatcher ? [{
      tile: 'db-dispatch', title: 'DB Dispatcher Demand', unit: 'outstanding requests',
      series: [
        { label: 'outstanding', color: 'var(--fork-0)', values: samples.map(s => s.dbDispatchOutstanding ?? 0) },
      ],
      fmt: (v: number) => Math.round(v).toString(),
      ceiling: { label: 'lane cap', value: dispatchLaneCap },
    }] : []),
  ])

  // Clamped shared index for the all-metrics summary panel, mirroring each
  // tile's own validIndex so both stay in lockstep while scrubbing.
  const masterIndex = $derived(sharedIndex !== null && sharedIndex < samples.length ? sharedIndex : null)

  // Reveal cues for the summary panel. It lands in a fixed corner far from the
  // pointer, so its arrival is announced three ways: an accent outline that
  // draws itself around the panel, a dashed tether back to the scrubbed point,
  // and a one-shot chip at the pointer naming where the readings went. The
  // accent follows the hovered tile, cycling the fork-N palette by tile index
  // exactly as the focus chips do.
  let activeTile = $state<string | null>(null)
  let anchorSvg: SVGSVGElement | null = null
  let tetherFrom = $state<{ x: number; y: number } | null>(null)
  let panelBox = $state<{ left: number; top: number; height: number } | null>(null)
  let crumb = $state<{ x: number; y: number } | null>(null)

  const toneIndex = $derived(tiles.findIndex(t => t.tile === activeTile))
  const activeTone = $derived(toneIndex >= 0 ? `var(--fork-${toneIndex % 8})` : 'var(--fork-0)')

  // Anchors the tether at the crosshair of the tile under the pointer. Pointer
  // handlers pass the rect they already measured; the scroll handler has none
  // and re-reads it, which is what keeps the line attached while the page moves.
  function updateTether(rect?: DOMRect) {
    if (!anchorSvg || sharedIndex === null || samples.length === 0) {
      tetherFrom = null
      return
    }
    const r = rect ?? anchorSvg.getBoundingClientRect()
    const ratio = xFor(Math.min(sharedIndex, samples.length - 1), samples.length) / W
    tetherFrom = { x: r.left + ratio * r.width, y: r.top + r.height / 2 }
  }

  // The chip is a discovery aid, not a running commentary: one appearance per
  // page visit is enough to teach where the readings land. The traced outline
  // and the tether carry every later hover.
  let crumbSpent = false
  function showCrumb(x: number, y: number) {
    if (crumbSpent) return
    crumbSpent = true
    crumb = { x, y }
  }

  // Scroll fires faster than paint, so the re-anchor rides a frame instead of
  // reading layout on every event.
  const scrubbing = $derived(sharedIndex !== null)
  $effect(() => {
    if (!scrubbing) return
    let frame = 0
    const onViewportChange = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        updateTether()
      })
    }
    window.addEventListener('scroll', onViewportChange, { passive: true })
    window.addEventListener('resize', onViewportChange)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      window.removeEventListener('scroll', onViewportChange)
      window.removeEventListener('resize', onViewportChange)
    }
  })

  // Sizes the outline to the panel it traces and records the panel's viewport
  // box for the tether endpoint. Two triggers, two different causes: the panel
  // grows when a metric appears mid-session (DB tiles arrive with the first
  // DB-backed sample), and it slides horizontally when the viewport width
  // changes under its right-anchored position.
  function reveal(node: HTMLElement) {
    const outline = node.querySelector('.trace-outline rect')
    const read = () => {
      const r = node.getBoundingClientRect()
      panelBox = { left: r.left, top: r.top, height: r.height }
      outline?.setAttribute('width', String(Math.max(0, r.width - 2)))
      outline?.setAttribute('height', String(Math.max(0, r.height - 2)))
    }
    read()
    const observer = new ResizeObserver(read)
    observer.observe(node)
    window.addEventListener('resize', read)
    return {
      destroy() {
        observer.disconnect()
        window.removeEventListener('resize', read)
        panelBox = null
      },
    }
  }
</script>

{#snippet chartTile(
  tile: string,
  title: string,
  unit: string,
  series: { label: string; color: string; values: number[] }[],
  fmt: (v: number) => string,
  ceiling: { label: string; value: number } | null = null,
  extra: { label: string; value: string }[] = [],
)}
  {@const disabled = disabledByTile.get(tile) ?? new Set<string>()}
  {@const visible = series.filter(s => !disabled.has(s.label))}
  {@const len = samples.length}
  <!-- The ceiling joins the bounds so a reference line above the data max
       is never clipped off the top of the auto-scaled plot. -->
  {@const [min, max] = bounds(...visible.map(s => s.values), ceiling ? [ceiling.value] : [])}
  {@const validIndex = sharedIndex !== null && sharedIndex < len ? sharedIndex : null}
  {@const crosshairX = validIndex !== null && visible.length > 0 ? xFor(validIndex, len) : null}
  {@const vi = validIndex ?? len - 1}
  <div class="space-y-2">
    <div class="flex items-baseline justify-between gap-3 flex-wrap">
      <span class="text-xs font-mono text-muted-foreground tracking-[0.15em] uppercase">{title} <span class="tracking-normal">({unit})</span></span>
      <span class="flex min-w-0 flex-wrap items-center gap-x-3 font-mono tabular-nums text-base font-semibold">
        {#each visible as s, si (si)}
          {@const latestValue = fmt(s.values[s.values.length - 1] ?? 0)}
          <TextTooltip
            text={latestValueTooltip(tile, title, visible.length > 1 ? s.label : '', latestValue)}
            class="flex items-center gap-1.5"
            align="right"
          >
            {#if visible.length > 1}
              <span class="inline-block h-2 w-2 rounded-sm shrink-0" style="background: {s.color}"></span>
            {/if}
            {latestValue}
          </TextTooltip>
        {/each}
        {#if extra.length > 0}
          <!-- Current point-in-time stats, not plotted as lines (e.g. DB
               connections' idle/free alongside the decayed in-use series). -->
          <span class="flex items-center gap-2.5 text-xs font-normal text-muted-foreground border-l border-border pl-3">
            {#each extra as e, ei (ei)}
              <span>{e.label} <span class="text-foreground font-semibold">{e.value}</span></span>
            {/each}
          </span>
        {/if}
      </span>
    </div>
    <div class="@container">
      {#if visible.length > 0}
        <!-- A narrow tile gives its full width to the plot, so the range is a line above it. -->
        <div class="mb-1 text-xs font-mono tabular-nums text-muted-foreground @xs:hidden">{fmt(min)} to {fmt(max)}</div>
      {/if}
      <div class="grid gap-x-2 gap-y-1 @xs:grid-cols-[6.5rem_minmax(0,1fr)]">
        <!-- y axis: tick values centered on their gridlines; column widened
             to fit the 16px floor (e.g. "123.4 MB/s") without clipping. -->
        <div class="relative hidden text-right text-xs leading-none @xs:block font-mono tabular-nums text-muted-foreground">
          {#if visible.length > 0}
            <span class="absolute inset-x-0 -translate-y-1/2" style="top: {(PY / H) * 100}%">{fmt(max)}</span>
            {#if middleValue}<span class="absolute inset-x-0 top-1/2 -translate-y-1/2">{fmt((min + max) / 2)}</span>{/if}
            <span class="absolute inset-x-0 -translate-y-1/2" style="top: {((PY + PH) / H) * 100}%">{fmt(min)}</span>
          {/if}
        </div>
        <div class="relative border border-border rounded-sm overflow-hidden bg-background">
          <!-- The crosshair scrubs a sample index, so the chart is a slider to
               AT: arrowing announces the sample's time and values via valuetext. -->
          <svg viewBox="0 0 {W} {H}" tabindex="0" role="slider" aria-label={srSummary(title, visible, fmt)}
            aria-orientation="horizontal" aria-valuemin={0} aria-valuemax={len - 1} aria-valuenow={vi}
            aria-valuetext={visible.length > 0
              ? `${timeLabels[vi]}: ${visible.map(s => `${s.label} ${fmt(s.values[vi])}`).join(', ')}`
              : 'all series hidden'}
            class="w-full h-auto block select-none [touch-action:pan-y] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onmousemove={e => onMove(e, tile)} onmouseleave={onLeave} onkeydown={e => onKey(e, tile)} onblur={onLeave}
            ontouchstart={e => onTouch(e, tile)} ontouchmove={e => onTouch(e, tile)} ontouchend={onTouchEnd}>
            {#each [PY, H / 2, PY + PH] as gy (gy)}
              <line x1="0" y1={gy} x2={W} y2={gy} stroke="currentColor" opacity="0.08" />
            {/each}
            {#each xTickIndexes(len) as ti (ti)}
              <line x1={xFor(ti, len)} y1={PY + PH} x2={xFor(ti, len)} y2={H} stroke="currentColor" opacity="0.25" />
            {/each}
            {#if ceiling && visible.length > 0}
              {@const cy = yFor(ceiling.value, min, max)}
              <line x1={PX} y1={cy} x2={PX + PW} y2={cy} stroke="currentColor" opacity="0.45" stroke-dasharray="6 4" />
            {/if}
            {#each visible as s, si (si)}
              {@const d = pathFor(s.values, min, max)}
              <path d={areaFor(d, s.values.length)} fill={s.color} opacity="0.06" />
              <path {d} fill="none" stroke={s.color} stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
            {/each}
            {#if validIndex !== null && crosshairX !== null}
              <line x1={crosshairX} y1={PY} x2={crosshairX} y2={PY + PH} stroke="currentColor" opacity="0.3" stroke-dasharray="3 3" />
              {#each visible as s, si (si)}
                <circle cx={crosshairX} cy={yFor(s.values[validIndex], min, max)} r="3" fill={s.color} stroke="var(--background)" stroke-width="1.5" />
              {/each}
            {/if}
          </svg>
          {#if ceiling && visible.length > 0}
            {@const cy = yFor(ceiling.value, min, max)}
            <!-- HTML, not SVG text, so the label keeps its size when the plot scales.
                 It goes below a line that is at the top of the plot. -->
            <span class="pointer-events-none absolute right-1 font-mono text-xs leading-none text-muted-foreground {cy < PY + 24 ? 'translate-y-1' : '-translate-y-full'}"
              style="top: {(cy / H) * 100}%" aria-hidden="true">{ceiling.label} {fmt(ceiling.value)}</span>
          {/if}
          {#if visible.length === 0}
            <div class="absolute inset-0 flex items-center justify-center text-xs font-mono text-muted-foreground">all series hidden</div>
          {/if}
          {#if validIndex !== null && crosshairX !== null}
            <!-- Pinned to the corner away from the crosshair: never clipped by
                 overflow-hidden and keeps the hovered region visible on every tile. -->
            {@const pinLeft = crosshairX / W > 0.55}
            <div class="absolute top-2 {pinLeft ? 'left-2' : 'right-2'} pointer-events-none z-10 rounded-sm border border-border bg-popover px-2.5 py-1.5 text-xs font-mono space-y-0.5 whitespace-nowrap shadow-sm"
              role="tooltip">
              <div class="text-muted-foreground">{timeLabels[validIndex]}</div>
              {#each visible as s, si (si)}
                <div class="flex items-center gap-2">
                  <span class="h-1.5 w-1.5 rounded-full shrink-0" style="background: {s.color}"></span>
                  <span class="text-muted-foreground">{s.label}</span>
                  <span class="ml-auto pl-3 tabular-nums">{fmt(s.values[validIndex])}</span>
                </div>
              {/each}
            </div>
          {/if}
        </div>
        <!-- x axis: time ticks + name, aligned under the plot -->
        <div class="hidden @xs:block"></div>
        <div class="space-y-1">
          <div class="relative h-5 text-xs leading-none font-mono tabular-nums text-muted-foreground" bind:clientWidth={plotWidth} bind:clientHeight={labelRow}>
            {#each xTickIndexes(len) as ti (ti)}
              {@const pct = (xFor(ti, len) / W) * 100}
              <span class="absolute top-0 whitespace-nowrap {ti === 0 ? '' : ti === len - 1 ? '-translate-x-full' : '-translate-x-1/2'}"
                style="left: {pct}%">{timeLabels[ti]}</span>
            {/each}
          </div>
          <div class="text-center text-xs font-mono uppercase tracking-[0.12em] text-muted-foreground">time</div>
        </div>
      </div>
    </div>
    {#if series.length > 1}
      <div class="flex flex-wrap gap-2">
        {#each series as s, si (si)}
          <button type="button" class="series-chip min-h-[44px] min-w-[44px] sm:min-h-6 sm:min-w-6" class:series-dimmed={disabled.has(s.label)}
            style="--chip-accent: {s.color}" onclick={() => toggleSeries(tile, s.label)} aria-pressed={!disabled.has(s.label)}>
            <span class="inline-block h-2 w-2 rounded-sm" style="background: {s.color}"></span>
            {s.label}
          </button>
        {/each}
      </div>
    {/if}
  </div>
{/snippet}

{#snippet chartTileSkeleton()}
  <div class="space-y-2">
    <div class="flex items-baseline justify-between">
      <Skeleton class="h-3.5 w-28" />
      <Skeleton class="h-4 w-20" />
    </div>
    <Skeleton class="w-full" style="aspect-ratio: {W} / {H}" />
  </div>
{/snippet}

<Card>
  <CardHeader>
    <div class="flex items-center justify-between gap-3 flex-wrap">
      <CardTitle class="text-base">Resource History</CardTitle>
      {#if intervalLabel}
        <span class="text-xs font-mono text-muted-foreground">every {intervalLabel} &middot; last {samples.length} samples &middot; hover, touch, or arrow keys correlate all charts</span>
      {/if}
    </div>
    {#if samples.length > 0 && tiles.length > 1}
      <!-- Focus filter: hides whole tiles (not series within one) so a
           reader debugging 2-3 metrics can shrink the grid down to just
           those; deselecting the last one resets back to all-visible.
           Each chip borders in its own tile accent (cycling the app's
           fork-N palette by tile index, decoupled from the per-series
           colors inside each tile) instead of a filled background. A
           hairline divider separates this from the title above rather
           than a second bordered panel: this already sits inside Card,
           and cards don't nest in this design system. -->
      <div class="mt-2 pt-2.5 border-t border-border flex flex-wrap items-center gap-2">
        <div class="flex flex-wrap items-center gap-2" role="group" aria-label="Visible metrics">
          {#each tiles as t, i (t.tile)}
            {@const active = !hiddenTiles.has(t.tile)}
            <button type="button" class="series-chip min-h-[44px] min-w-[44px] sm:min-h-6 sm:min-w-6" class:series-dimmed={!active}
              style="--chip-accent: var(--fork-{i % 8})"
              onclick={() => toggleTile(t.tile)} aria-pressed={active}>
              {t.title}
            </button>
          {/each}
        </div>
        <div class="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="sm" disabled={hiddenTiles.size === 0} onclick={invertTiles}>Toggle</Button>
          <Button variant="ghost" size="sm" disabled={hiddenTiles.size === 0} onclick={selectAllTiles}>Reset</Button>
        </div>
      </div>
    {/if}
  </CardHeader>
  <CardContent class="pt-0">
    {#if error}
      <div role="alert" class="flex items-start gap-2 rounded-sm border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
        <TriangleAlert class="mt-0.5 size-4 shrink-0" />
        <span>{error}</span>
      </div>
    {:else if loading && samples.length === 0}
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-x-8 gap-y-6" role="status" aria-busy="true" aria-label="Loading resource history">
        {#each { length: 4 } as _, i (i)}
          {@render chartTileSkeleton()}
        {/each}
      </div>
    {:else if samples.length === 0}
      <p class="text-sm text-muted-foreground">No history yet. Check back in a few sample intervals.</p>
    {:else}
      {@const visibleTiles = tiles.filter(t => !hiddenTiles.has(t.tile))}
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-x-8 gap-y-6">
        {#each visibleTiles as t (t.tile)}
          {@render chartTile(t.tile, t.title, t.unit, t.series, t.fmt, t.ceiling ?? null, t.extra ?? [])}
        {/each}
      </div>
      {#if masterIndex !== null}
        <!-- All-metrics summary: consolidates every tile's value at the
             scrubbed instant into one panel instead of the 9 scattered
             per-tile boxes, so the full reading is visible at a glance.
             Always lists every tile regardless of the focus filter above.
             Hiding a tile from the grid declutters the view; it doesn't
             mean the reader wants that metric missing from the full
             reading. Fixed to the viewport (not the grid) and portaled to
             body so it stays put while the page scrolls; desktop-only
             (matches the lg: two-column grid), clearing the sticky app
             header's 3.5rem height. Per-tile boxes still cover the
             single-column layout. -->
        {#if tetherFrom && panelBox}
          <!-- Tether: leads the eye from the scrubbed point to the panel. It
               sits below the sticky header (z-40) so a chart scrolled under
               the header never draws a line across it. -->
          <svg use:portal aria-hidden="true" style="--tone: {activeTone}"
            class="hidden lg:block fixed inset-0 w-screen h-screen z-30 pointer-events-none">
            <line x1={tetherFrom.x} y1={tetherFrom.y} x2={panelBox.left} y2={panelBox.top + Math.min(panelBox.height / 2, 60)}
              stroke="var(--tone)" stroke-width="1.5" stroke-dasharray="4 4" opacity="0.5" />
            <circle cx={tetherFrom.x} cy={tetherFrom.y} r="3" fill="var(--tone)" opacity="0.8" />
          </svg>
        {/if}
        <div use:portal use:reveal role="tooltip" style="--tone: {activeTone}"
          class="reveal-panel hidden lg:block fixed top-16 right-4 z-50 w-96 max-w-[85vw] pointer-events-none rounded-sm border border-border bg-popover shadow-sm font-mono text-xs">
          <!-- Outline traced on arrival, then faded out. Sized by the reveal action. -->
          <svg class="trace-outline" aria-hidden="true"><rect x="1" y="1" pathLength="100" /></svg>
          <div class="px-3 py-2 border-b border-border text-muted-foreground">{timeLabels[masterIndex]}</div>
          <div class="max-h-[calc(100vh-6rem)] overflow-y-auto px-3 py-2 space-y-2.5">
            {#each tiles as t (t.tile)}
              {@const disabled = disabledByTile.get(t.tile) ?? new Set<string>()}
              {@const visible = t.series.filter(s => !disabled.has(s.label))}
              {#if visible.length > 0}
                <div>
                  <div class="text-muted-foreground tracking-[0.1em] uppercase text-xs">{t.title}</div>
                  <div class="flex flex-wrap gap-x-3 gap-y-0.5 mt-0.5">
                    {#each visible as s (s.label)}
                      <span class="flex items-center gap-1.5">
                        <span class="h-1.5 w-1.5 rounded-full shrink-0" style="background: {s.color}"></span>
                        {#if visible.length > 1}<span class="text-muted-foreground">{s.label}</span>{/if}
                        <span class="tabular-nums">{t.fmt(s.values[masterIndex])}</span>
                      </span>
                    {/each}
                  </div>
                </div>
              {/if}
            {/each}
          </div>
        </div>
      {/if}
    {/if}
  </CardContent>
</Card>

{#if crumb}
  <!-- One-shot chip at the pointer, naming where the full reading appeared.
       Self-retiring: the fade-out end removes it. -->
  <div use:portal aria-hidden="true" onanimationend={() => (crumb = null)}
    style="left: {Math.min(crumb.x + 16, window.innerWidth - 200)}px; top: {Math.max(8, crumb.y - 32)}px; --tone: {activeTone}"
    class="reveal-crumb hidden lg:block fixed z-50 pointer-events-none whitespace-nowrap rounded-sm border bg-popover px-2 py-0.5 font-mono text-xs text-muted-foreground shadow-sm">
    All readings &#8599;
  </div>
{/if}

<style>
  .series-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 10px;
    border: 2px solid var(--chip-accent, currentColor);
    border-radius: 0;
    font-size: 1rem;
    cursor: pointer;
    background: transparent;
    color: inherit;
    transition: opacity 0.15s;
  }
  .series-dimmed { color: var(--muted-foreground); border-style: dashed; border-color: var(--input); filter: grayscale(1); }

  /* The panel mounts fresh for every scrub session, so these arrival
     animations play once per session, not once per sample. */
  .reveal-panel {
    animation: panel-in 160ms ease-out both;
  }
  @keyframes panel-in {
    from { opacity: 0; transform: translateX(8px); }
    to { opacity: 1; transform: none; }
  }

  .trace-outline {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
    pointer-events: none;
  }
  .trace-outline rect {
    fill: none;
    stroke: var(--tone);
    stroke-width: 2;
    stroke-dasharray: 100;
    animation: trace-draw 720ms ease-out both;
  }
  @keyframes trace-draw {
    0% { stroke-dashoffset: 100; opacity: 1; }
    55% { stroke-dashoffset: 0; opacity: 1; }
    100% { stroke-dashoffset: 0; opacity: 0; }
  }

  .reveal-crumb {
    border-color: color-mix(in oklch, var(--tone) 55%, var(--border));
    animation: crumb-in 900ms ease-out both;
  }
  @keyframes crumb-in {
    0% { opacity: 0; transform: translateY(4px); }
    18% { opacity: 1; transform: none; }
    72% { opacity: 1; }
    100% { opacity: 0; }
  }

  /* Reduced motion keeps the cue and drops the travel: the outline holds as a
     static accent frame, then fades. The global reduced-motion rule clamps
     every animation to 0.01ms, so each override restates its own duration and
     wins on class specificity. */
  @media (prefers-reduced-motion: reduce) {
    .reveal-panel { animation: none !important; }
    .trace-outline rect {
      stroke-dasharray: none !important;
      animation: trace-hold 900ms linear both !important;
    }
    .reveal-crumb { animation: crumb-hold 900ms linear both !important; }
  }
  @keyframes trace-hold {
    0%, 60% { opacity: 1; }
    100% { opacity: 0; }
  }
  @keyframes crumb-hold {
    0%, 72% { opacity: 1; }
    100% { opacity: 0; }
  }
</style>
