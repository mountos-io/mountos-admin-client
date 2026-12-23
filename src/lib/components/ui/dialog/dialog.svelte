<script lang="ts">
  import { AlertDialog, Dialog as DialogPrimitive } from "bits-ui";
  import { setOpening } from "./dialog-portal.svelte";

  let {
    open = $bindable(false), alert = false, children, ...restProps
  }: DialogPrimitive.RootProps & {
    /** Role alertdialog, for a dialog that asks the user to confirm an action. */
    alert?: boolean;
  } = $props();

  // A dialog can stay open while the state behind `open` changes, and that is not a new opening.
  const isOpen = $derived(open);
  let count = 0;
  const opening = $derived(isOpen ? ++count : count);
  setOpening(() => opening);

  const Root = $derived(alert ? AlertDialog.Root : DialogPrimitive.Root);
</script>

<Root bind:open {...restProps}>
  {#if children}{@render children()}{/if}
</Root>
