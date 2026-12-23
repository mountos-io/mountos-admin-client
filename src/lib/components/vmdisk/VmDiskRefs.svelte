<script lang="ts">
  import { Card, CardHeader, CardTitle, CardContent } from '#lib/components/ui/card/index.js'
  import { Button } from '#lib/components/ui/button/index.js'
  import { Badge } from '#lib/components/ui/badge/index.js'
  import { Input } from '#lib/components/ui/input/index.js'
  import { Label } from '#lib/components/ui/label/index.js'
  import { Checkbox } from '#lib/components/ui/checkbox/index.js'
  import * as Dialog from '#lib/components/ui/dialog/index.js'
  import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '#lib/components/ui/table/index.js'
  import EmptyState from '#lib/components/shared/EmptyState.svelte'
  import TableSkeleton from '#lib/components/shared/TableSkeleton.svelte'
  import ConfirmDialog from '#lib/components/shared/ConfirmDialog.svelte'
  import type { VmDiskApi, VmDiskRef } from '#lib/core/api/vmdisk.js'
  import { microsToDate, nextCursor } from '#lib/core/utils/vmdisk.js'
  import { formatDate, formatRelative } from '#lib/core/utils/format.js'
  import { handleApiError, showSuccessToast } from '#lib/core/utils/toast.js'
  import { errorText } from '#lib/core/utils/message.js'

  let { api, canWrite }: { api: VmDiskApi; canWrite: boolean } = $props()

  const ID = /^\d+$/

  let refs = $state<VmDiskRef[]>([])
  let next = $state<string | undefined>()
  let loading = $state(true)
  let loadingMore = $state(false)
  let error = $state<string | null>(null)

  let createOpen = $state(false)
  let name = $state('')
  let versionId = $state('')
  let fixed = $state(false)
  let moveTarget = $state<VmDiskRef | null>(null)
  let newVersionId = $state('')
  let deleteTarget = $state<VmDiskRef | null>(null)
  let deleteOpen = $state(false)
  let saving = $state(false)

  async function load() {
    loading = true
    error = null
    try {
      const p = await api.listRefs({ limit: 200 })
      refs = p.items ?? []
      next = nextCursor(p)
    } catch (e: unknown) {
      refs = []
      error = errorText(e, 'Failed to load refs')
    } finally {
      loading = false
    }
  }

  async function more() {
    if (!next) return
    loadingMore = true
    try {
      const p = await api.listRefs({ limit: 200, after: next })
      refs = [...refs, ...(p.items ?? [])]
      next = nextCursor(p)
    } catch (e: unknown) {
      handleApiError(e, 'Failed to load more refs')
    } finally {
      loadingMore = false
    }
  }

  async function create() {
    saving = true
    try {
      await api.createRef(name.trim(), versionId, fixed)
      showSuccessToast(`Ref "${name.trim()}" created`)
      createOpen = false
      await load()
    } catch (e: unknown) {
      handleApiError(e, 'Failed to create ref')
    } finally {
      saving = false
    }
  }

  async function move() {
    if (!moveTarget) return
    saving = true
    try {
      await api.moveRef(moveTarget.name, moveTarget.version, newVersionId)
      showSuccessToast(`Ref "${moveTarget.name}" moved`)
      moveTarget = null
      await load()
    } catch (e: unknown) {
      handleApiError(e, 'Failed to move ref')
    } finally {
      saving = false
    }
  }

  async function remove() {
    if (!deleteTarget) return
    const t = deleteTarget
    await api.deleteRef(t.name, t.version)
    showSuccessToast(`Ref "${t.name}" deleted`)
    await load()
  }

  $effect(() => { void load() })
</script>

<Card>
  <CardHeader row>
    <CardTitle>Refs{loading || error ? '' : ` (${refs.length}${next ? '+' : ''})`}</CardTitle>
    {#if canWrite}
      <Button size="sm" variant="outline" onclick={() => { name = ''; versionId = ''; fixed = false; createOpen = true }}>Create ref</Button>
    {/if}
  </CardHeader>
  <CardContent class="space-y-3">
    {#if loading}
      <TableSkeleton caption="Loading refs" rows={3} cells={[{ width: 'w-32' }, { width: 'w-16' }, { width: 'w-16' }, { width: 'w-24' }]}>
        {#snippet header()}
          <TableRow>
            <TableHead class="th-cyber">Name</TableHead><TableHead class="th-cyber">Version</TableHead>
            <TableHead class="th-cyber">Fixed</TableHead><TableHead class="th-cyber">Created</TableHead>
          </TableRow>
        {/snippet}
      </TableSkeleton>
    {:else if error}
      <div role="alert" class="flex flex-wrap items-center gap-3 text-sm text-destructive">
        <span>{error}</span>
        <Button variant="outline" size="sm" onclick={load}>Retry</Button>
      </div>
    {:else if refs.length === 0}
      <EmptyState title="No refs" description="A ref gives a name to a version." />
    {:else}
      <Table containerLabel="Disk refs">
        <TableHeader>
          <TableRow>
            <TableHead class="th-cyber">Name</TableHead>
            <TableHead class="th-cyber">Version</TableHead>
            <TableHead class="th-cyber">Fixed</TableHead>
            <TableHead class="th-cyber hidden md:table-cell">Creator fork</TableHead>
            <TableHead class="th-cyber hidden md:table-cell">Created</TableHead>
            {#if canWrite}<TableHead class="th-cyber"><span class="sr-only">Actions</span></TableHead>{/if}
          </TableRow>
        </TableHeader>
        <TableBody>
          {#each refs as r (r.name)}
            {@const created = microsToDate(r.createdAt)}
            <TableRow>
              <TableCell class="text-sm font-mono break-all">{r.name}</TableCell>
              <TableCell class="text-sm font-mono">{r.version}</TableCell>
              <TableCell>{#if r.fixed}<Badge variant="warning">Fixed</Badge>{:else}<span class="text-sm text-muted-foreground">No</span>{/if}</TableCell>
              <TableCell class="text-sm font-mono text-muted-foreground hidden md:table-cell">{r.creatorFork || '·'}</TableCell>
              <TableCell class="text-sm text-muted-foreground whitespace-nowrap hidden md:table-cell" title={created ? formatDate(created) : undefined}>{created ? formatRelative(created) : '·'}</TableCell>
              {#if canWrite}
                <TableCell class="text-right whitespace-nowrap">
                  <Button variant="outline" size="sm" disabled={r.fixed} aria-label="Move ref {r.name}" onclick={() => { moveTarget = r; newVersionId = '' }}>Move</Button>
                  <Button variant="outline" size="sm" disabled={r.fixed} aria-label="Delete ref {r.name}" onclick={() => { deleteTarget = r; deleteOpen = true }}>Delete</Button>
                </TableCell>
              {/if}
            </TableRow>
          {/each}
        </TableBody>
      </Table>
      {#if next}
        <Button variant="outline" size="sm" onclick={more} disabled={loadingMore}>Load more refs</Button>
      {/if}
    {/if}
  </CardContent>
</Card>

<Dialog.Root bind:open={createOpen}>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>Create ref</Dialog.Title>
      <Dialog.Description class="mt-2">Name a version. A fixed ref cannot move or be deleted.</Dialog.Description>
    </Dialog.Header>
    <div class="space-y-4 py-2">
      <div class="space-y-1.5">
        <Label for="vmdisk-ref-name" class="text-sm font-semibold">Name</Label>
        <Input id="vmdisk-ref-name" bind:value={name} placeholder="base-image" />
      </div>
      <div class="space-y-1.5">
        <Label for="vmdisk-ref-version" class="text-sm font-semibold">Version id</Label>
        <Input id="vmdisk-ref-version" bind:value={versionId} inputmode="numeric" placeholder="123" aria-invalid={versionId !== '' && !ID.test(versionId)} />
      </div>
      <div class="flex items-center gap-2">
        <Checkbox id="vmdisk-ref-fixed" bind:checked={fixed} />
        <Label for="vmdisk-ref-fixed" class="text-sm">Fixed</Label>
      </div>
    </div>
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (createOpen = false)}>Cancel</Button>
      <Button variant="default" disabled={saving || !name.trim() || !ID.test(versionId)} onclick={create}>{saving ? 'Creating…' : 'Create'}</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root open={moveTarget !== null} onOpenChange={(o) => { if (!o) moveTarget = null }}>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>Move ref {moveTarget?.name}</Dialog.Title>
      <Dialog.Description class="mt-2">The ref now names version {moveTarget?.version}. The move fails if another change moved it first.</Dialog.Description>
    </Dialog.Header>
    <div class="space-y-1.5 py-2">
      <Label for="vmdisk-ref-new-version" class="text-sm font-semibold">New version id</Label>
      <Input id="vmdisk-ref-new-version" bind:value={newVersionId} inputmode="numeric" placeholder="124" aria-invalid={newVersionId !== '' && !ID.test(newVersionId)} />
    </div>
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (moveTarget = null)}>Cancel</Button>
      <Button variant="default" disabled={saving || !ID.test(newVersionId) || newVersionId === moveTarget?.version} onclick={move}>{saving ? 'Moving…' : 'Move'}</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<ConfirmDialog bind:open={deleteOpen} variant="destructive" confirmLabel="Delete"
  title="Delete ref" description={`Delete ref "${deleteTarget?.name ?? ''}"? The version stays. Only the name is removed.`}
  onConfirm={remove} />
