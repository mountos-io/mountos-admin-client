<script lang="ts">
  import { Command as CommandPrimitive } from "bits-ui";
  import { cn } from "#lib/utils.js";
  import { commandListId } from "./command.svelte";

  let {
    ref = $bindable(null),
    class: className,
    children,
    ...restProps
  }: CommandPrimitive.ListProps = $props();

  const listId = commandListId();
</script>

<CommandPrimitive.List
  bind:ref
  id={listId}
  data-slot="command-list"
  class={cn("max-h-[300px] scroll-py-1 overflow-y-auto overflow-x-hidden", className)}
  {...restProps}
>
  <!-- The input reads the viewport to set aria-activedescendant. -->
  <CommandPrimitive.Viewport>
    {@render children?.()}
  </CommandPrimitive.Viewport>
</CommandPrimitive.List>
