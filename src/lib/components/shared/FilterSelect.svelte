<script lang="ts">
  import { cn } from '#lib/utils.js'
  import { Popover, PopoverTrigger, PopoverContent } from '#lib/components/ui/popover/index.js'
  import { Button } from '#lib/components/ui/button/index.js'
  import LoadError from '#lib/components/shared/LoadError.svelte'
  import ChevronDown from '@lucide/svelte/icons/chevron-down'
  import Check from '@lucide/svelte/icons/check'

  let {
    options, value = $bindable(''), placeholder = 'Select...',
    onchange, class: className, label, loadError = '', onRetry,
  }: {
    options: readonly { value: string; label: string }[]
    value?: string
    placeholder?: string
    onchange?: (value: string) => void
    class?: string
    label?: string
    /** The options did not load. The list then shows this text and a Retry button. */
    loadError?: string
    onRetry?: () => void
  } = $props()

  const uid = $props.id()
  let open = $state(false)
  let listboxEl = $state<HTMLDivElement | null>(null)
  const selectedIndex = $derived(options.findIndex(o => o.value === value))
  const selectedLabel = $derived(options[selectedIndex]?.label ?? '')
  const name = $derived(label ?? placeholder)

  let activeIndex = $state(0)

  function focusOption(index: number) {
    activeIndex = Math.max(0, Math.min(index, options.length - 1))
    listboxEl?.querySelectorAll<HTMLButtonElement>('[role="option"]')[activeIndex]?.focus()
  }

  function onOptionKeydown(e: KeyboardEvent) {
    const target = { ArrowDown: activeIndex + 1, ArrowUp: activeIndex - 1, Home: 0, End: options.length - 1 }[e.key]
    if (target === undefined) return
    e.preventDefault()
    focusOption(target)
  }
</script>

<Popover bind:open>
  <PopoverTrigger>
    {#snippet child({ props })}
      <Button {...props} variant="outline" size="sm"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={selectedLabel ? `${name}: ${selectedLabel}` : name}
        aria-controls={open ? `${uid}-listbox` : undefined}
        class={cn(
          "justify-between gap-1.5 min-w-24 max-w-[12rem] min-h-[44px] sm:min-h-0",
          value ? "font-semibold" : "font-normal text-muted-foreground",
          className
        )}>
        <span class="truncate">{selectedLabel || placeholder}</span>
        <ChevronDown class="h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
      </Button>
    {/snippet}
  </PopoverTrigger>
  <PopoverContent class="w-[--bits-popover-anchor-width] min-w-36 p-1" align="start"
    onOpenAutoFocus={(e) => { e.preventDefault(); focusOption(selectedIndex) }}>
    <div bind:this={listboxEl} id="{uid}-listbox" role="listbox" aria-label={name}>
      {#each options as opt, i (opt.value)}
        <button
          type="button"
          role="option"
          aria-selected={opt.value === value}
          tabindex={i === activeIndex ? 0 : -1}
          class={cn(
            "flex w-full items-center gap-2 rounded-sm px-2 py-2 text-sm outline-none cursor-pointer min-h-[44px] sm:min-h-0",
            "hover:bg-accent hover:text-accent-foreground",
            "focus-visible:bg-accent focus-visible:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            opt.value === value && "bg-accent/50"
          )}
          onclick={() => { value = opt.value; open = false; onchange?.(opt.value) }}
          onkeydown={onOptionKeydown}
        >
          <Check class={cn("h-4 w-4 shrink-0", opt.value === value ? "opacity-100" : "opacity-0")} aria-hidden="true" />
          <span class="truncate">{opt.label}</span>
        </button>
      {/each}
    </div>
    {#if loadError}
      <div class="p-2"><LoadError compact message={loadError} {onRetry} /></div>
    {/if}
  </PopoverContent>
</Popover>
