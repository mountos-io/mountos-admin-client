<script lang="ts" generics="T">
  import type { Snippet } from 'svelte'
  import { toast } from 'svelte-sonner'

  // Loads a dialog the first time it opens and keeps it mounted after that, so
  // its close animation and the return of focus work.
  let { open, load, children }: {
    open: boolean
    load: () => Promise<{ default: T }>
    children: Snippet<[T]>
  } = $props()

  let component = $state.raw<T | null>(null)
  let loading = false

  $effect(() => {
    if (!open || component || loading) return
    loading = true
    load()
      .then((module) => { component = module.default })
      .catch((e) => {
        console.error('Dialog did not load:', e)
        toast.error('This dialog did not load. Reload the page.')
      })
      .finally(() => { loading = false })
  })
</script>

{#if component}{@render children(component)}{/if}
