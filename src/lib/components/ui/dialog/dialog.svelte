<script lang="ts">
  import { Dialog as DialogPrimitive } from "bits-ui";
  import { setOpening } from "./dialog-portal.svelte";

  let {
    open = $bindable(false), children, ...restProps
  }: DialogPrimitive.RootProps = $props();

  // A dialog can stay open while the state behind `open` changes, and that is not a new opening.
  const isOpen = $derived(open);
  let count = 0;
  const opening = $derived(isOpen ? ++count : count);
  setOpening(() => opening);
</script>

<DialogPrimitive.Root bind:open {...restProps}>
  {#if children}{@render children()}{/if}
</DialogPrimitive.Root>
