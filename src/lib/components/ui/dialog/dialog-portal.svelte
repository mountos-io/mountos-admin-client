<script lang="ts" module>
  import { getContext, setContext } from "svelte";

  const KEY = Symbol("dialog-opening");

  /** Takes a value that changes each time the dialog opens. */
  export const setOpening = (opening: () => number) => setContext(KEY, opening);
</script>

<script lang="ts">
  import { Dialog as DialogPrimitive } from "bits-ui";

  let props: DialogPrimitive.PortalProps = $props();
  const opening = getContext<() => number>(KEY);
</script>

<!-- All dialogs have one z-index, so the last one in the page is on top. A new portal goes to the
     end of the page, which puts the dialog that opened last above the others. -->
{#key opening()}
  <DialogPrimitive.Portal {...props} />
{/key}
