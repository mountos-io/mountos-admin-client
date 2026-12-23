<script lang="ts">
  import EmptyState from '#lib/components/shared/EmptyState.svelte'
  import LoadError from '#lib/components/shared/LoadError.svelte'
  import { isNotFoundError } from '#lib/core/api/errors.js'
  import { errorText } from '#lib/core/utils/message.js'

  // Takes the place of an object that did not load. Only a 404 says that the object does not exist.
  let { error, noun, onRetry }: { error: unknown; noun: string; onRetry: () => void } = $props()
</script>

{#if isNotFoundError(error)}
  <EmptyState title="{noun} not found" description="It may have been removed, or the address is wrong." />
{:else}
  <LoadError message={errorText(error, `The ${noun.toLowerCase()} did not load.`)} {onRetry} />
{/if}
