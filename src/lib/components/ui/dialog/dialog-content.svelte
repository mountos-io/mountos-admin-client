<script lang="ts">
  import { Dialog as DialogPrimitive } from "bits-ui";
  import XIcon from "@lucide/svelte/icons/x";
  import type { Snippet } from "svelte";
  import DialogOverlay from "./dialog-overlay.svelte";
  import DialogPortal from "./dialog-portal.svelte";
  import { dialogFocus } from "./dialog-focus.js";
  import { cn, type WithoutChildrenOrChild } from "#lib/utils.js";

  let {
    ref = $bindable(null), class: className, portalProps, children,
    showCloseButton = true, onOpenAutoFocus, onCloseAutoFocus, ...restProps
  }: WithoutChildrenOrChild<DialogPrimitive.ContentProps> & {
    portalProps?: DialogPrimitive.PortalProps;
    children?: Snippet;
    showCloseButton?: boolean;
  } = $props();

  const focus = dialogFocus(() => ref);
</script>

<DialogPortal {...portalProps}>
  <DialogOverlay />
  <DialogPrimitive.Content bind:ref data-slot="dialog-content"
    onOpenAutoFocus={(e) => { focus.opened(); onOpenAutoFocus?.(e); }}
    onCloseAutoFocus={(e) => { onCloseAutoFocus?.(e); focus.closed(e); }}
    class={cn(
      "bg-background data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed left-[50%] top-[50%] z-50 grid grid-cols-[minmax(0,1fr)] w-full max-w-[calc(100%-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto wrap-break-word translate-x-[-50%] translate-y-[-50%] gap-4 rounded-sm border p-4 sm:p-6 shadow-none duration-200 sm:max-w-lg",
      className
    )} {...restProps}>
    {@render children?.()}
    {#if showCloseButton}
      <DialogPrimitive.Close
        class="ring-offset-background focus:ring-ring rounded-xs focus:outline-hidden absolute right-2 top-2 inline-flex items-center justify-center min-h-[44px] min-w-[44px] sm:min-h-8 sm:min-w-8 sm:right-2 sm:top-2 sm:p-0 opacity-70 transition-[color,opacity] hover:opacity-100 hover:text-primary active:text-primary focus:ring-2 focus:ring-offset-2 disabled:pointer-events-none [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0">
        <XIcon />
        <span class="sr-only">Close</span>
      </DialogPrimitive.Close>
    {/if}
  </DialogPrimitive.Content>
</DialogPortal>
