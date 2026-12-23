<script lang="ts">
  import type { Snippet } from 'svelte'
  import { cn } from '#lib/utils.js'
  import { copyText } from '#lib/core/utils/clipboard.js'
  import { createTip, portal } from './tip.svelte.js'
  import CopyIcon from '@lucide/svelte/icons/copy'
  import CheckIcon from '@lucide/svelte/icons/check'

  // Hover/focus tooltip for content that reveals itself (e.g. truncated
  // table cells) rather than InfoTip's dedicated lightbulb trigger. The
  // wrapped content itself is the trigger. Shares InfoTip's portal/position/
  // dismiss mechanics (WCAG 1.4.13: hoverable, dismissible via Escape, closes
  // on scroll/resize instead of following stale coordinates).
  // align is a prop (applied via inline style), not a `text-left`-style
  // Tailwind class in `class`. The trigger renders as a <button>, and
  // browsers default buttons to `text-align: center` (Preflight resets
  // font/color inheritance for form elements but not this), so simply
  // omitting an alignment class would NOT fall through to the ambient
  // table-cell alignment the way a plain <span> would. An inline style is
  // also the only reliable way to force it back to the caller's ambient
  // alignment: tailwind-merge doesn't treat an arbitrary `[text-align:...]`
  // class as conflicting with `text-left`/`text-right`, so both would
  // survive in the merged class list with an unpredictable winner.
  let { text, class: className, copyable = false, align = 'inherit', children }: { text: string; class?: string; copyable?: boolean; align?: 'inherit' | 'left' | 'right' | 'center'; children: Snippet } = $props()

  let copied = $state(false)
  let copyTimer: ReturnType<typeof setTimeout> | undefined
  const width = 360
  const tip = createTip(() => width, 80)
  const tipId = $props.id()

  async function handleClick() {
    if (!copyable) return
    await copyText(text)
    copied = true
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => { copied = false }, 2000)
  }

  $effect(() => () => { if (copyTimer) clearTimeout(copyTimer) })
</script>

<button
  type="button"
  class={cn('tap-link bg-transparent border-none text-inherit rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', copyable ? 'cursor-pointer' : 'cursor-help', className)}
  style:text-align={align}
  aria-describedby={tip.show ? tipId : undefined}
  onpointerenter={tip.open}
  onpointerleave={tip.leave}
  onfocus={tip.open}
  onblur={tip.close}
  onclick={handleClick}
>
  {@render children()}
</button>

{#if tip.show}
  <div
    use:portal
    id={tipId}
    role="tooltip"
    class="fixed z-50 pointer-events-auto rounded-sm border border-border bg-card px-3 py-2 space-y-1.5"
    style:left={tip.pos.left}
    style:top={tip.pos.top}
    style:transform={tip.pos.transform}
    style:max-width="min({width}px, calc(100vw - 1.5rem))"
    onpointerenter={tip.keep}
    onpointerleave={tip.leave}
    onpointerdown={(e) => e.stopPropagation()}
  >
    <p class="text-sm leading-relaxed text-foreground break-words">{text}</p>
    {#if copyable}
      <p class="flex items-center gap-1.5 text-xs font-mono uppercase tracking-wider {copied ? 'text-primary' : 'text-muted-foreground'}">
        {#if copied}
          <CheckIcon class="w-3.5 h-3.5" />Copied
        {:else}
          <CopyIcon class="w-3.5 h-3.5" />Click to copy
        {/if}
      </p>
    {/if}
  </div>
{/if}
