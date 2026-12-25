<script lang="ts">
  import { untrack } from 'svelte'
  import { Card, CardHeader, CardTitle, CardContent } from '#lib/components/ui/card/index.js'
  import { Button } from '#lib/components/ui/button/index.js'
  import { Badge, type BadgeVariant } from '#lib/components/ui/badge/index.js'
  import { CyberSkeleton } from '#lib/components/ui/skeleton/index.js'
  import EmptyState from '#lib/components/shared/EmptyState.svelte'
  import type { VmDiskApi, VmDiskCount, VmDiskSummary } from '#lib/core/api/vmdisk.js'
  import { bytesOf, formatRatio, formatShare, summaryIsEmpty, totalCount, sessionStateVariant, versionStateVariant } from '#lib/core/utils/vmdisk.js'
  import { formatBytes } from '#lib/core/utils/format.js'
  import { errorText } from '#lib/core/utils/message.js'

  // The summary covers the whole volume. reload changes to ask for a fresh read.
  let { api, reload = 0 }: { api: VmDiskApi; reload?: number } = $props()

  let summary = $state<VmDiskSummary | null>(null)
  let loading = $state(true)
  let error = $state<string | null>(null)
  let ctrl: AbortController | null = null

  async function load(a: VmDiskApi) {
    ctrl?.abort()
    const c = ctrl = new AbortController()
    loading = true
    error = null
    try {
      const s = await a.getSummary(c.signal)
      if (ctrl !== c) return
      summary = s
    } catch (e: unknown) {
      if ((e as Error).name === 'AbortError' || ctrl !== c) return
      summary = null
      error = errorText(e, 'Failed to load the summary')
    } finally {
      if (ctrl === c) loading = false
    }
  }

  $effect(() => {
    const a = api
    void reload
    untrack(() => { void load(a) })
    return () => ctrl?.abort()
  })

  const sessionTotals = $derived.by(() => {
    const m = new Map<string, number>()
    for (const c of summary?.sessions ?? []) m.set(c.state, (m.get(c.state) ?? 0) + c.count)
    return [...m].map(([name, count]): VmDiskCount => ({ name, count }))
  })
</script>

{#snippet counts(title: string, list: VmDiskCount[], variant: (name: string) => BadgeVariant)}
  <div class="space-y-1.5">
    <dt class="text-xs uppercase tracking-widest text-muted-foreground">{title}</dt>
    <dd class="flex flex-wrap items-center gap-1.5">
      <span class="text-xl font-semibold tabular-nums">{totalCount(list)}</span>
      {#each list as c (c.name)}
        <Badge variant={variant(c.name)}>{c.name} {c.count}</Badge>
      {/each}
    </dd>
  </div>
{/snippet}

{#snippet bytes(title: string, value: string, hint?: string)}
  <div class="space-y-1.5">
    <dt class="text-xs uppercase tracking-widest text-muted-foreground">{title}</dt>
    <dd>
      <span class="text-xl font-semibold tabular-nums">{value}</span>
      {#if hint}<span class="block text-xs text-muted-foreground">{hint}</span>{/if}
    </dd>
  </div>
{/snippet}

<Card>
  <CardHeader><CardTitle>Summary</CardTitle></CardHeader>
  <CardContent>
    {#if loading}
      <div role="status" aria-busy="true" aria-label="Loading summary" class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-4">
        {#each { length: 8 } as _, i (i)}
          <CyberSkeleton class="h-12 w-full" />
        {/each}
      </div>
    {:else if error}
      <div role="alert" class="flex flex-wrap items-center gap-3 text-sm text-destructive">
        <span>{error}</span>
        <Button variant="outline" size="sm" onclick={() => load(api)}>Retry</Button>
      </div>
    {:else if summary && summaryIsEmpty(summary)}
      <EmptyState title="No data" description="This volume holds no disks or stored data yet." />
    {:else if summary}
      <dl class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-x-6 gap-y-4">
        {@render counts('Disks', summary.disks, () => 'secondary')}
        {@render counts('Versions', summary.versions, versionStateVariant)}
        {@render counts('Sessions', sessionTotals, sessionStateVariant)}
        {@render counts('Chunks', summary.chunks, (n) => (n === 'live' ? 'success' : n === 'quarantined' ? 'warning' : 'outline'))}
        {@render counts('Packs', summary.packs, (n) => (n === 'dead' ? 'outline' : 'secondary'))}
        {@render bytes('Logical (live versions)', formatBytes(bytesOf(summary.liveLogicalBytes)), 'Image size of flattened versions')}
        {@render bytes('Physical (live versions)', formatBytes(bytesOf(summary.livePhysicalBytes)), 'Bytes the versions wrote')}
        {@render bytes('Dedup ratio', formatRatio(summary.dedupRatio), 'Logical bytes per stored byte')}
        {@render bytes('Pack bytes', formatBytes(bytesOf(summary.packBytes)), `${formatBytes(bytesOf(summary.packLiveBytes))} live`)}
        {@render bytes('Dead share', formatShare(summary.deadShare), `${formatBytes(bytesOf(summary.deadBytes))} in packs`)}
      </dl>
    {/if}
  </CardContent>
</Card>
