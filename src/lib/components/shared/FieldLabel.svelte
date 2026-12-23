<script lang="ts">
  import Label from '#lib/components/ui/label/label.svelte'
  import InfoTip from '#lib/components/shared/InfoTip.svelte'
  import type { Snippet } from 'svelte'

  let {
    id, for: forId, tooltip, class: className, children,
  }: {
    id?: string
    for?: string
    tooltip?: string
    class?: string
    children: Snippet
  } = $props()
  const uid = $props.id()
  const labelId = $derived(id ?? uid)
</script>

<!-- The tip is a sibling of the label: a button inside a label adds its name to the name of the field. -->
{#if tooltip}
  <span class="inline-flex items-center gap-1">
    <Label id={labelId} for={forId} class={className}>{@render children()}</Label>
    <InfoTip text={tooltip} labelledby={labelId} />
  </span>
{:else}
  <Label {id} for={forId} class={className}>{@render children()}</Label>
{/if}
