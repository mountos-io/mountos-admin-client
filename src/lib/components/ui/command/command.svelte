<script lang="ts" module>
  import { getContext, setContext } from "svelte";

  const LIST_ID = Symbol("command-list-id");
  // The list and the input of one command share this id, so the input can name the list it controls.
  export const commandListId = () => getContext<string | undefined>(LIST_ID);
</script>

<script lang="ts">
  import { Command as CommandPrimitive } from "bits-ui";
  import { cn } from "#lib/utils.js";

  let {
    ref = $bindable(null),
    value = $bindable(""),
    class: className,
    ...restProps
  }: CommandPrimitive.RootProps = $props();

  const id = $props.id();
  setContext(LIST_ID, `${id}-list`);
</script>

<CommandPrimitive.Root
  bind:value
  bind:ref
  data-slot="command"
  class={cn(
    "bg-popover text-popover-foreground flex h-full w-full flex-col overflow-hidden rounded-sm",
    className
  )}
  {...restProps}
/>
