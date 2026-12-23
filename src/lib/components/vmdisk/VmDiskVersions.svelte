<script lang="ts">
  import { Card, CardHeader, CardTitle, CardContent } from '#lib/components/ui/card/index.js'
  import { Button } from '#lib/components/ui/button/index.js'
  import { Badge } from '#lib/components/ui/badge/index.js'
  import { Input } from '#lib/components/ui/input/index.js'
  import { Label } from '#lib/components/ui/label/index.js'
  import * as Dialog from '#lib/components/ui/dialog/index.js'
  import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '#lib/components/ui/table/index.js'
  import EmptyState from '#lib/components/shared/EmptyState.svelte'
  import TableSkeleton from '#lib/components/shared/TableSkeleton.svelte'
  import type { VmDiskApi, VmDiskVersion } from '#lib/core/api/vmdisk.js'
  import { buildVersionRows, bytesOf, cloneSummary, indentRem, microsToDate, nextCursor, versionStateVariant } from '#lib/core/utils/vmdisk.js'
  import { formatBytes, formatDate, formatRelative } from '#lib/core/utils/format.js'
  import { handleApiError, showErrorToast, showSuccessToast } from '#lib/core/utils/toast.js'
  import { errorText } from '#lib/core/utils/message.js'

  let { api, diskId, canWrite, onCloned }: {
    api: VmDiskApi
    diskId: string
    canWrite: boolean
    onCloned: () => void
  } = $props()

  const MAX_CLONES = 64

  let versions = $state<VmDiskVersion[]>([])
  let next = $state<string | undefined>()
  let loading = $state(true)
  let loadingMore = $state(false)
  let error = $state<string | null>(null)
  const rows = $derived(buildVersionRows(versions))

  let cloneTarget = $state<VmDiskVersion | null>(null)
  let cloneCount = $state('1')
  let cloning = $state(false)
  const cloneN = $derived(Number(cloneCount))
  const cloneValid = $derived(Number.isInteger(cloneN) && cloneN >= 1 && cloneN <= MAX_CLONES)

  async function load() {
    loading = true
    error = null
    try {
      const p = await api.listVersions({ disk: diskId, limit: 200 })
      versions = p.items ?? []
      next = nextCursor(p)
    } catch (e: unknown) {
      versions = []
      error = errorText(e, 'Failed to load versions')
    } finally {
      loading = false
    }
  }

  async function more() {
    if (!next) return
    loadingMore = true
    try {
      const p = await api.listVersions({ disk: diskId, limit: 200, after: next })
      versions = [...versions, ...(p.items ?? [])]
      next = nextCursor(p)
    } catch (e: unknown) {
      handleApiError(e, 'Failed to load more versions')
    } finally {
      loadingMore = false
    }
  }

  async function clone() {
    if (!cloneTarget || !cloneValid) return
    cloning = true
    try {
      const r = await api.cloneVersion(cloneTarget.id, cloneN)
      const s = cloneSummary(r.items ?? [])
      if (s.failed > 0) showErrorToast(`${s.ok} cloned, ${s.failed} failed`, { description: s.firstError })
      else showSuccessToast(s.ok === 1 ? 'Disk cloned' : `${s.ok} disks cloned`)
      cloneTarget = null
      onCloned()
    } catch (e: unknown) {
      handleApiError(e, 'Failed to clone version')
    } finally {
      cloning = false
    }
  }

  $effect(() => { void load() })
</script>

<Card>
  <CardHeader><CardTitle>Versions of disk {diskId}{loading || error ? '' : ` (${versions.length}${next ? '+' : ''})`}</CardTitle></CardHeader>
  <CardContent class="space-y-3">
    {#if loading}
      <TableSkeleton caption="Loading versions" rows={3} cells={[{ width: 'w-24' }, { width: 'w-16' }, { width: 'w-16' }, { width: 'w-16' }, { width: 'w-10' }, { width: 'w-24' }]}>
        {#snippet header()}
          <TableRow>
            <TableHead class="th-cyber">Version</TableHead><TableHead class="th-cyber">Parent</TableHead><TableHead class="th-cyber">Size</TableHead>
            <TableHead class="th-cyber">State</TableHead><TableHead class="th-cyber">Pins</TableHead><TableHead class="th-cyber">Bytes</TableHead>
          </TableRow>
        {/snippet}
      </TableSkeleton>
    {:else if error}
      <div role="alert" class="flex flex-wrap items-center gap-3 text-sm text-destructive">
        <span>{error}</span>
        <Button variant="outline" size="sm" onclick={load}>Retry</Button>
      </div>
    {:else if rows.length === 0}
      <EmptyState title="No versions" description="This disk has no versions." />
    {:else}
      <Table containerLabel="Disk versions">
        <TableHeader>
          <TableRow>
            <TableHead class="th-cyber">Version</TableHead>
            <TableHead class="th-cyber hidden sm:table-cell">Parent</TableHead>
            <TableHead class="th-cyber">Size</TableHead>
            <TableHead class="th-cyber">State</TableHead>
            <TableHead class="th-cyber">Pins</TableHead>
            <TableHead class="th-cyber hidden md:table-cell">Logical</TableHead>
            <TableHead class="th-cyber hidden md:table-cell">Physical</TableHead>
            <TableHead class="th-cyber hidden lg:table-cell">Created</TableHead>
            {#if canWrite}<TableHead class="th-cyber"><span class="sr-only">Actions</span></TableHead>{/if}
          </TableRow>
        </TableHeader>
        <TableBody>
          {#each rows as { version: v, depth } (v.id)}
            {@const created = microsToDate(v.createdAt)}
            <TableRow>
              <TableCell class="text-sm font-mono whitespace-nowrap" style="padding-left: {indentRem(depth)}rem">
                {#if depth > 0}<span class="text-muted-foreground" aria-hidden="true">└ </span>{/if}{v.id}
              </TableCell>
              <TableCell class="text-sm font-mono text-muted-foreground hidden sm:table-cell">{v.parent && v.parent !== '0' ? v.parent : '·'}</TableCell>
              <TableCell class="text-sm tabular-nums whitespace-nowrap">{formatBytes(bytesOf(v.size))}</TableCell>
              <TableCell><Badge variant={versionStateVariant(v.state)}>{v.state}</Badge></TableCell>
              <TableCell class="text-sm tabular-nums">{v.pins}</TableCell>
              <TableCell class="text-sm tabular-nums whitespace-nowrap hidden md:table-cell">{formatBytes(bytesOf(v.logicalBytes))}</TableCell>
              <TableCell class="text-sm tabular-nums whitespace-nowrap hidden md:table-cell">{formatBytes(bytesOf(v.physicalBytes))}</TableCell>
              <TableCell class="text-sm text-muted-foreground whitespace-nowrap hidden lg:table-cell" title={created ? formatDate(created) : undefined}>{created ? formatRelative(created) : '·'}</TableCell>
              {#if canWrite}
                <TableCell class="text-right">
                  <Button variant="outline" size="sm" disabled={v.state !== 'live'} aria-label="Clone version {v.id}"
                    onclick={() => { cloneTarget = v; cloneCount = '1' }}>Clone</Button>
                </TableCell>
              {/if}
            </TableRow>
          {/each}
        </TableBody>
      </Table>
      {#if next}
        <Button variant="outline" size="sm" onclick={more} disabled={loadingMore}>Load more versions</Button>
      {/if}
    {/if}
  </CardContent>
</Card>

<Dialog.Root open={cloneTarget !== null} onOpenChange={(o) => { if (!o) cloneTarget = null }}>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>Clone version {cloneTarget?.id}</Dialog.Title>
      <Dialog.Description class="mt-2">Each clone is a new disk that starts from this version.</Dialog.Description>
    </Dialog.Header>
    <div class="space-y-1.5 py-2">
      <Label for="vmdisk-clone-count" class="text-sm font-semibold">Number of clones</Label>
      <Input id="vmdisk-clone-count" type="number" min="1" max={MAX_CLONES} bind:value={cloneCount}
        aria-invalid={!cloneValid} aria-describedby="vmdisk-clone-hint" />
      <p id="vmdisk-clone-hint" class="text-xs {cloneValid ? 'text-muted-foreground' : 'text-destructive'}">Enter a whole number from 1 to {MAX_CLONES}.</p>
    </div>
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (cloneTarget = null)}>Cancel</Button>
      <Button variant="default" disabled={cloning || !cloneValid} onclick={clone}>{cloning ? 'Cloning…' : 'Clone'}</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
