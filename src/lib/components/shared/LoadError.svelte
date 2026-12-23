<script lang="ts">
  import { Button } from '#lib/components/ui/button/index.js'
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert'

  // Takes the place of a list that did not load, so the page does not say that the list is empty.
  let { message, onRetry }: { message: string; onRetry?: () => void } = $props()
</script>

<div class="space-y-3 py-8">
  <div role="alert" class="flex items-start gap-2 rounded-sm border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
    <TriangleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
    <span>{message}</span>
  </div>
  {#if onRetry}
    <div class="flex justify-center">
      <Button variant="outline" size="sm" onclick={() => onRetry()}>Retry</Button>
    </div>
  {/if}
</div>
