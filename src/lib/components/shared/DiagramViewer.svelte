<script lang="ts">
  import { Button } from '#lib/components/ui/button/index.js'
  import ZoomIn from '@lucide/svelte/icons/zoom-in'
  import ZoomOut from '@lucide/svelte/icons/zoom-out'
  import Maximize2 from '@lucide/svelte/icons/maximize-2'
  import type { Snippet } from 'svelte'

  // Shared zoom frame for the "How it works" diagrams. At 100% the smallest
  // label is 1rem high and the frame scrolls. "Fit" shows the whole diagram.
  // Zoom changes the diagram width, so every part stays in reach of the
  // scrollbars.
  let { ariaLabel, children }: { ariaLabel: string; children: Snippet } = $props()

  const MIN = 1, MAX = 2, STEP = 0.25
  let scale = $state(1)
  let fit = $state(false)

  function zoomIn() {
    if (fit) { fit = false; scale = MIN } else scale = Math.min(MAX, scale + STEP)
  }
  function zoomOut() {
    if (scale > MIN && !fit) scale = Math.max(MIN, scale - STEP)
    else fit = true
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (e.key === '+' || e.key === '=') zoomIn()
    else if (e.key === '-') zoomOut()
    else if (e.key === '0') fit = true
    else return
    e.preventDefault()
  }
</script>

<div class="space-y-2">
  <div class="flex items-center justify-end gap-1">
    <Button variant="ghost" size="icon" type="button"
      class="size-8 min-h-[44px] min-w-[44px] sm:min-h-8 sm:min-w-8"
      aria-label="Zoom out" aria-disabled={fit} onclick={zoomOut}>
      <ZoomOut class="size-4" aria-hidden="true" />
    </Button>
    <span class="w-14 text-center text-xs tabular-nums text-muted-foreground" aria-live="polite">{fit ? 'Fit' : `${Math.round(scale * 100)}%`}</span>
    <Button variant="ghost" size="icon" type="button"
      class="size-8 min-h-[44px] min-w-[44px] sm:min-h-8 sm:min-w-8"
      aria-label="Zoom in" aria-disabled={!fit && scale >= MAX} onclick={zoomIn}>
      <ZoomIn class="size-4" aria-hidden="true" />
    </Button>
    <Button variant="ghost" size="icon" type="button"
      class="size-8 min-h-[44px] min-w-[44px] sm:min-h-8 sm:min-w-8"
      aria-label="Fit the diagram to the frame" aria-pressed={fit} onclick={() => fit = !fit}>
      <Maximize2 class="size-4" aria-hidden="true" />
    </Button>
  </div>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div class="max-h-[80dvh] overflow-auto border bg-card p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:p-4"
    tabindex="0" role="group" aria-label={`${ariaLabel}, scrollable`} onkeydown={onKeydown}>
    <div class="mx-auto {fit ? 'w-full' : 'w-fit'}" style="--diagram-width: {fit ? '100%' : 'initial'}; --diagram-scale: {scale};">
      {@render children()}
    </div>
  </div>
</div>
