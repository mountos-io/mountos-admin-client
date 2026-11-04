<script lang="ts">
  import { untrack } from 'svelte'
  import { Card, CardHeader, CardTitle, CardContent } from '#lib/components/ui/card/index.js'
  import { Button } from '#lib/components/ui/button/index.js'
  import EmptyState from '#lib/components/shared/EmptyState.svelte'
  import ForkPicker from '#lib/components/volume-tree/ForkPicker.svelte'
  import TableSkeleton from '#lib/components/shared/TableSkeleton.svelte'
  import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '#lib/components/ui/table/index.js'
  import { Badge } from '#lib/components/ui/badge/index.js'
  import { request } from '#lib/core/stores/client.svelte.js'
  import { createVmDiskApi, createVmDiskHostApi, type VmDisk, type VmDiskSession } from '#lib/core/api/vmdisk.js'
  import { liveSessionByDisk } from '#lib/core/utils/vmdisk.js'
  import { formatBytes } from '#lib/core/utils/format.js'
  import VmDiskVersions from './VmDiskVersions.svelte'
  import VmDiskRefs from './VmDiskRefs.svelte'
  import VmDiskSessions from './VmDiskSessions.svelte'
  import VmDiskHosts from './VmDiskHosts.svelte'
  import VmDiskSummary from './VmDiskSummary.svelte'

  // canWrite: the volume is active and the caller may change it.
  // canOperate: the caller may detach or discard a session, and enrol or revoke
  // a host (system admin only).
  let { volumeId, forkOptions, canWrite, canOperate }: {
    volumeId: number
    forkOptions: { value: string; label: string }[]
    canWrite: boolean
    canOperate: boolean
  } = $props()

  const PAGE = 200

  let fork = $state('main')
  const api = $derived(createVmDiskApi(request, volumeId, fork))
  const hostApi = $derived(createVmDiskHostApi(request, volumeId))

  let disks = $state<VmDisk[]>([])
  let disksNext = $state<string | undefined>()
  let sessions = $state<VmDiskSession[]>([])
  let sessionsNext = $state<string | undefined>()
  let loading = $state(true)
  let loadingMore = $state(false)
  let error = $state<string | null>(null)
  let selectedDisk = $state<string | null>(null)
  let ctrl: AbortController | null = null
  let summaryReload = $state(0)

  const live = $derived(liveSessionByDisk(sessions))

  async function load(a: typeof api) {
    ctrl?.abort()
    const c = ctrl = new AbortController()
    loading = true
    error = null
    selectedDisk = null
    try {
      const [d, s] = await Promise.all([
        a.listDisks({ limit: PAGE }, c.signal),
        a.listSessions({ limit: PAGE }, c.signal),
      ])
      if (ctrl !== c) return
      disks = d.items ?? []
      disksNext = d.next || undefined
      sessions = s.items ?? []
      sessionsNext = s.next || undefined
    } catch (e: unknown) {
      if ((e as Error).name === 'AbortError' || ctrl !== c) return
      disks = []
      sessions = []
      error = e instanceof Error ? e.message : 'Failed to load VM disks'
    } finally {
      if (ctrl === c) loading = false
    }
  }

  async function refreshSessions() {
    try {
      const s = await api.listSessions({ limit: PAGE })
      sessions = s.items ?? []
      sessionsNext = s.next || undefined
    } catch { /* The table keeps its last rows. The next reload shows the error. */ }
  }

  async function moreDisks() {
    if (!disksNext) return
    loadingMore = true
    try {
      const d = await api.listDisks({ limit: PAGE, after: disksNext })
      disks = [...disks, ...(d.items ?? [])]
      disksNext = d.next || undefined
    } catch (e: unknown) {
      error = e instanceof Error ? e.message : 'Failed to load more disks'
    } finally {
      loadingMore = false
    }
  }

  async function moreSessions() {
    if (!sessionsNext) return
    try {
      const s = await api.listSessions({ limit: PAGE, after: sessionsNext })
      sessions = [...sessions, ...(s.items ?? [])]
      sessionsNext = s.next || undefined
    } catch (e: unknown) {
      error = e instanceof Error ? e.message : 'Failed to load more sessions'
    }
  }

  $effect(() => {
    const a = api
    untrack(() => { void load(a) })
    return () => ctrl?.abort()
  })
</script>

<div class="space-y-6">
  <div class="flex flex-wrap items-end gap-3">
    <div class="space-y-1.5">
      <span class="text-sm font-semibold">Fork</span>
      <ForkPicker options={forkOptions} value={fork} placeholder="Select fork" onchange={(v) => (fork = v ?? 'main')} />
    </div>
    <Button variant="outline" size="sm" onclick={() => { summaryReload++; void load(api) }} disabled={loading}>Refresh</Button>
  </div>

  {#if error}
    <div role="alert" class="flex flex-wrap items-center gap-3 rounded-sm border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive">
      <span>{error}</span>
      <Button variant="outline" size="sm" onclick={() => load(api)}>Retry</Button>
    </div>
  {/if}

  <VmDiskSummary {api} reload={summaryReload} />

  <Card>
    <CardHeader><CardTitle>Disks ({disks.length}{disksNext ? '+' : ''})</CardTitle></CardHeader>
    <CardContent class="space-y-3">
      {#if loading}
        <TableSkeleton caption="Loading disks" rows={3} cells={[{ width: 'w-16' }, { width: 'w-16' }, { width: 'w-20' }, { width: 'w-16' }, { width: 'w-32' }, { width: 'w-16' }]}>
          {#snippet header()}
            <TableRow>
              <TableHead class="th-cyber">Disk</TableHead><TableHead class="th-cyber">Kind</TableHead><TableHead class="th-cyber">Size</TableHead>
              <TableHead class="th-cyber">Head</TableHead><TableHead class="th-cyber">Live session</TableHead><TableHead class="th-cyber"></TableHead>
            </TableRow>
          {/snippet}
        </TableSkeleton>
      {:else if disks.length === 0 && !error}
        <EmptyState title="No disks" description="This fork has no VM disks yet." />
      {:else if disks.length > 0}
        <Table containerLabel="VM disks">
          <TableHeader>
            <TableRow>
              <TableHead class="th-cyber">Disk</TableHead>
              <TableHead class="th-cyber">Kind</TableHead>
              <TableHead class="th-cyber">Size</TableHead>
              <TableHead class="th-cyber hidden md:table-cell">Head version</TableHead>
              <TableHead class="th-cyber">Live session</TableHead>
              <TableHead class="th-cyber"><span class="sr-only">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {#each disks as d (d.id)}
              {@const s = live.get(d.id)}
              <TableRow data-state={selectedDisk === d.id ? 'selected' : undefined}>
                <TableCell class="text-sm font-mono">{d.id}</TableCell>
                <TableCell><Badge variant="secondary">{d.kind}</Badge></TableCell>
                <TableCell class="text-sm tabular-nums whitespace-nowrap">{formatBytes(d.size)}</TableCell>
                <TableCell class="text-sm font-mono text-muted-foreground hidden md:table-cell">{d.headVersion || '·'}</TableCell>
                <TableCell class="text-sm">
                  {#if s}
                    <span class="font-mono">{s.host}</span> <span class="text-muted-foreground">epoch {s.epoch}</span>
                  {:else}
                    <span class="text-muted-foreground">None</span>
                  {/if}
                </TableCell>
                <TableCell class="text-right">
                  <Button variant={selectedDisk === d.id ? 'primary' : 'outline'} size="sm"
                    aria-pressed={selectedDisk === d.id}
                    aria-label="Versions of disk {d.id}"
                    onclick={() => (selectedDisk = selectedDisk === d.id ? null : d.id)}>Versions</Button>
                </TableCell>
              </TableRow>
            {/each}
          </TableBody>
        </Table>
        {#if disksNext}
          <Button variant="outline" size="sm" onclick={moreDisks} disabled={loadingMore}>Load more disks</Button>
        {/if}
      {/if}
    </CardContent>
  </Card>

  {#if selectedDisk}
    {#key `${fork}/${selectedDisk}`}
      <VmDiskVersions {api} diskId={selectedDisk} {canWrite} onCloned={refreshSessions} />
    {/key}
  {/if}

  {#key fork}
    <VmDiskRefs {api} {canWrite} />
  {/key}

  <VmDiskSessions {api} {sessions} {loading} hasMore={!!sessionsNext} {canOperate}
    onMore={moreSessions} onChanged={refreshSessions} />

  <VmDiskHosts api={hostApi} canOperate={canOperate && canWrite} />
</div>
