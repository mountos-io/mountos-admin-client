<script lang="ts" module>
  export type InlineSegment = { kind: 'text' | 'bold' | 'code'; value: string }
  export type Block = { kind: 'list'; items: InlineSegment[][] } | { kind: 'para'; lines: InlineSegment[][] }

  // Inline markdown: **bold** and `code` spans, in whichever order they
  // appear. Kept minimal (no links/italics), this is tooltip copy, not a
  // document. Exported (alongside parseBlocks) so the parser is unit-
  // testable without mounting the component.
  export function parseInline(line: string): InlineSegment[] {
    const out: InlineSegment[] = []
    const re = /\*\*([^*]+)\*\*|`([^`]+)`/g
    let last = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(line)) !== null) {
      if (m.index > last) out.push({ kind: 'text', value: line.slice(last, m.index) })
      out.push(m[1] !== undefined ? { kind: 'bold', value: m[1] } : { kind: 'code', value: m[2] })
      last = m.index + m[0].length
    }
    if (last < line.length) out.push({ kind: 'text', value: line.slice(last) })
    return out
  }

  // Blank-line-separated blocks (paragraphs), each either a bullet list
  // (every non-empty line starts with the existing "• " convention already
  // used across every InfoTip call site) or a plain paragraph, whose own
  // single newlines become soft line breaks (not a new paragraph).
  export function parseBlocks(text: string): Block[] {
    const blocks: Block[] = []
    for (const raw of text.split(/\n{2,}/)) {
      const lines = raw.split('\n').filter((l) => l.length > 0)
      if (lines.length === 0) continue
      if (lines.every((l) => l.trimStart().startsWith('• '))) {
        blocks.push({ kind: 'list', items: lines.map((l) => parseInline(l.trimStart().slice(2))) })
      } else {
        blocks.push({ kind: 'para', lines: lines.map(parseInline) })
      }
    }
    return blocks
  }
</script>

<script lang="ts">
  import Lightbulb from '@lucide/svelte/icons/lightbulb'
  import { createTip, portal } from './tip.svelte.js'

  // `label` is the subject of the tip. `labelledby` is the id of an element that shows it.
  type Subject = { label: string; labelledby?: never } | { labelledby: string; label?: never }
  let { text, width = 400, label, labelledby }: { text: string; width?: number } & Subject = $props()

  const tip = createTip(() => width, 160)
  const uid = $props.id()
  const tipId = `${uid}-tip`
  const blocks = $derived(parseBlocks(text))
</script>

<button
  type="button"
  id={uid}
  class="hit-area inline-flex cursor-help bg-transparent border-none p-1 items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
  aria-label={label ? `More info: ${label}` : 'More info:'}
  aria-labelledby={labelledby ? `${uid} ${labelledby}` : undefined}
  aria-describedby={tip.show ? tipId : undefined}
  onpointerenter={tip.open}
  onpointerleave={tip.leave}
  onfocus={tip.open}
  onblur={tip.close}
>
  <Lightbulb class="size-3.5 text-warning" aria-hidden="true" />
</button>

{#if tip.show}
  <div
    use:portal
    id={tipId}
    role="tooltip"
    class="fixed z-50 pointer-events-auto rounded-sm border border-border bg-card px-3.5 py-3"
    style:left={tip.pos.left}
    style:top={tip.pos.top}
    style:transform={tip.pos.transform}
    style:max-width="min({width}px, calc(100vw - 1.5rem))"
    onpointerenter={tip.keep}
    onpointerleave={tip.leave}
    onpointerdown={(e) => e.stopPropagation()}
  >
    <div class="grid gap-2 text-base leading-relaxed text-foreground">
      {#each blocks as block}
        {#if block.kind === 'list'}
          <ul class="grid gap-1 pl-4 list-disc marker:text-muted-foreground">
            {#each block.items as line}
              <li>{#each line as seg}{#if seg.kind === 'bold'}<strong class="font-semibold text-foreground">{seg.value}</strong>{:else if seg.kind === 'code'}<code class="rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.9em]">{seg.value}</code>{:else}{seg.value}{/if}{/each}</li>
            {/each}
          </ul>
        {:else}
          <p>
            {#each block.lines as line, i}
              {#if i > 0}<br />{/if}
              {#each line as seg}{#if seg.kind === 'bold'}<strong class="font-semibold text-foreground">{seg.value}</strong>{:else if seg.kind === 'code'}<code class="rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.9em]">{seg.value}</code>{:else}{seg.value}{/if}{/each}
            {/each}
          </p>
        {/if}
      {/each}
    </div>
  </div>
{/if}
