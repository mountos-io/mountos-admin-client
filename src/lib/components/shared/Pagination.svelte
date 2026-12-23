<script lang="ts" module>
  // A list page replaces its content with a skeleton while the next page
  // loads, and this component unmounts with it. The next mount on the same
  // route gives the focus back to the button that was pressed.
  let pressed: { path: string; next: boolean } | null = null
</script>

<script lang="ts">
  import { Button } from '#lib/components/ui/button/index.js'
  import { onMount } from 'svelte'

  let { currentPage, totalPages, onPageChange }: {
    currentPage: number; totalPages: number; onPageChange: (page: number) => void
  } = $props()

  let prevRef = $state<HTMLElement | null>(null)
  let nextRef = $state<HTMLElement | null>(null)

  // aria-disabled, not disabled: a button that turns disabled at the first or
  // last page drops keyboard focus to the body.
  function go(page: number) {
    if (page < 1 || page > totalPages) return
    pressed = { path: location.pathname, next: page > currentPage }
    onPageChange(page)
  }

  onMount(() => {
    if (pressed?.path === location.pathname && document.activeElement === document.body) {
      (pressed.next ? nextRef : prevRef)?.focus({ preventScroll: true })
    }
    pressed = null
  })

  function handlePrevKey(e: KeyboardEvent) {
    if (e.key === 'ArrowRight') { e.preventDefault(); nextRef?.focus() }
    else if (e.key === 'Home') { e.preventDefault(); go(1) }
    else if (e.key === 'End') { e.preventDefault(); go(totalPages) }
  }

  function handleNextKey(e: KeyboardEvent) {
    if (e.key === 'ArrowLeft') { e.preventDefault(); prevRef?.focus() }
    else if (e.key === 'Home') { e.preventDefault(); go(1) }
    else if (e.key === 'End') { e.preventDefault(); go(totalPages) }
  }
</script>

{#if totalPages > 1}
  <nav aria-label="Pagination" class="flex flex-wrap items-center justify-center gap-1 sm:gap-2 py-4">
    <Button bind:ref={prevRef} variant="outline" size="sm" class="min-h-[44px] sm:min-h-0" aria-disabled={currentPage <= 1} onclick={() => go(currentPage - 1)} onkeydown={handlePrevKey} aria-label="Go to previous page">
      Previous
    </Button>
    <span class="text-xs sm:text-sm text-muted-foreground" role="status" aria-live="polite">Page {currentPage} of {totalPages}</span>
    <Button bind:ref={nextRef} variant="outline" size="sm" class="min-h-[44px] sm:min-h-0" aria-disabled={currentPage >= totalPages} onclick={() => go(currentPage + 1)} onkeydown={handleNextKey} aria-label="Go to next page">
      Next
    </Button>
  </nav>
{/if}
