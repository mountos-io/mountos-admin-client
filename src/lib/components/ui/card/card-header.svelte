<script lang="ts">
  import { cn, type WithElementRef } from "#lib/utils.js";
  import type { HTMLAttributes } from "svelte/elements";

  let {
    ref = $bindable(null), class: className, row = false, children, ...restProps
  }: WithElementRef<HTMLAttributes<HTMLDivElement>> & {
    /** Puts a title and its action on one row. The action goes below the title when the row is too narrow. */
    row?: boolean
  } = $props();
</script>

<div bind:this={ref} data-slot="card-header"
  class={cn("@container/card-header [.border-b]:pb-6 px-6 *:min-w-0", row
    ? "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 *:first:flex-1 *:first:basis-48"
    : "has-data-[slot=card-action]:grid-cols-[1fr_auto] grid auto-rows-min grid-rows-[auto_auto] items-start gap-1.5", className)}
  {...restProps}>
  {@render children?.()}
</div>
