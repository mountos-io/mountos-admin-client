<script lang="ts">
  import { Button } from '#lib/components/ui/button/index.js'
  import { sentence } from '#lib/core/utils/message.js'
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert'

  // Takes the place of a list that did not load, so the page does not say that the list is empty.
  // Set `compact` for a part that did not load next to content that did.
  let { message, onRetry, retryLabel = 'Retry', compact = false }: {
    message: string; onRetry?: () => void; retryLabel?: string; compact?: boolean
  } = $props()
</script>

<div class={["space-y-3", !compact && "py-8"]}>
  <div role="alert" class="flex items-start gap-2 rounded-sm border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
    <TriangleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
    <span class="min-w-0 wrap-anywhere">{sentence(message)}</span>
  </div>
  {#if onRetry}
    <div class={["flex", !compact && "justify-center"]}>
      <Button variant="outline" size="sm" onclick={onRetry}>{retryLabel}</Button>
    </div>
  {/if}
</div>
