<script lang="ts">
  import { untrack } from 'svelte'
  import { Card, CardHeader, CardTitle, CardContent } from '#lib/components/ui/card/index.js'
  import { Button } from '#lib/components/ui/button/index.js'
  import { Input } from '#lib/components/ui/input/index.js'
  import { Label } from '#lib/components/ui/label/index.js'
  import * as Dialog from '#lib/components/ui/dialog/index.js'
  import EmptyState from '#lib/components/shared/EmptyState.svelte'
  import ForkPicker from '#lib/components/volume-tree/ForkPicker.svelte'
  import TableSkeleton from '#lib/components/shared/TableSkeleton.svelte'
  import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '#lib/components/ui/table/index.js'
  import { Badge } from '#lib/components/ui/badge/index.js'
  import { ApiError } from '#lib/core/api/errors.js'
  import { request } from '#lib/core/stores/client.svelte.js'
  import { createVmDiskApi, createVmDiskHostApi, type VmDisk, type VmDiskSession } from '#lib/core/api/vmdisk.js'
  import { bytesOf, liveSessionByDisk, nextCursor } from '#lib/core/utils/vmdisk.js'
  import { formatBytes } from '#lib/core/utils/format.js'
  import { handleApiError, showSuccessToast } from '#lib/core/utils/toast.js'
  import { errorText } from '#lib/core/utils/message.js'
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

  // Sizes are whole GiB in the form and bytes on the wire. The server bounds the maximum.
  const GIB = 1073741824
  let createDiskOpen = $state(false)
  let diskSizeGiB = $state('128')
  let diskKind = $state<'root' | 'data'>('data')
  let diskName = $state('')
  let savingDisk = $state(false)
  const diskSizeValid = $derived(/^[1-9]\d{0,5}$/.test(diskSizeGiB))
  const diskNameValid = $derived(diskName.trim().length > 0 && new TextEncoder().encode(diskName.trim()).length <= 64)

  // generatedDiskName returns a random name that the user may edit.
  function generatedDiskName(): string {
    const b = crypto.getRandomValues(new Uint8Array(6))
    return `disk-${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`
  }

  function openCreateDisk() {
    diskSizeGiB = '128'
    diskKind = 'data'
    diskName = generatedDiskName()
    createDiskOpen = true
  }

  async function createDisk() {
    savingDisk = true
    try {
      const bytes = (BigInt(diskSizeGiB) * BigInt(GIB)).toString()
      await api.createDisk(bytes, diskKind, diskName.trim())
      showSuccessToast('Disk added')
      createDiskOpen = false
      await load(api)
    } catch (e: unknown) {
      handleApiError(e, 'Failed to add disk')
    } finally {
      savingDisk = false
    }
  }

  function submitDisk(e: SubmitEvent) {
    e.preventDefault()
    if (diskSizeValid && diskNameValid && !savingDisk) void createDisk()
  }

  // A grow needs a size above the current one. The server refuses with 409 while a
  // session is attached. The dialog then shows the refusal and the attached sessions.
  let growTarget = $state<VmDisk | null>(null)
  let growSizeGiB = $state('')
  let growing = $state(false)
  let growRefusal = $state<string | null>(null)
  const growSizeValid = $derived(
    /^[1-9]\d{0,5}$/.test(growSizeGiB) && growTarget !== null &&
      BigInt(growSizeGiB) * BigInt(GIB) > BigInt(growTarget.size || '0'),
  )

  function openGrowDisk(d: VmDisk) {
    growSizeGiB = ''
    growRefusal = null
    growTarget = d
  }

  async function growDisk() {
    if (!growTarget) return
    growing = true
    growRefusal = null
    try {
      const bytes = (BigInt(growSizeGiB) * BigInt(GIB)).toString()
      await api.growDisk(growTarget.id, bytes)
      showSuccessToast('Disk grown')
      growTarget = null
      await load(api)
    } catch (e: unknown) {
      if (e instanceof ApiError && e.status === 409) {
        growRefusal = errorText(e, 'The disk cannot grow')
        void refreshSessions()
      } else {
        handleApiError(e, 'Failed to grow disk')
      }
    } finally {
      growing = false
    }
  }

  function submitGrow(e: SubmitEvent) {
    e.preventDefault()
    if (growSizeValid && !growing) void growDisk()
  }

  let deleteTarget = $state<VmDisk | null>(null)
  let deleteForce = $state(false)
  let deletingDisk = $state(false)

  function openDeleteDisk(d: VmDisk) {
    deleteForce = false
    deleteTarget = d
  }

  async function deleteDisk() {
    if (!deleteTarget) return
    deletingDisk = true
    try {
      const id = deleteTarget.id
      await api.deleteDisk(id, deleteForce)
      showSuccessToast('Disk deleted')
      deleteTarget = null
      if (selectedDisk === id) selectedDisk = null
      await load(api)
    } catch (e: unknown) {
      handleApiError(e, 'Failed to delete disk')
    } finally {
      deletingDisk = false
    }
  }

  async function setDiskLock(d: VmDisk, lock: boolean) {
    try {
      if (lock) await api.lockDisk(d.id)
      else await api.unlockDisk(d.id)
      showSuccessToast(lock ? 'Disk locked' : 'Disk unlocked')
    } catch (e: unknown) {
      handleApiError(e, lock ? 'Failed to lock disk' : 'Failed to unlock disk')
    }
  }

  let disks = $state<VmDisk[]>([])
  let disksNext = $state<string | undefined>()
  let sessions = $state<VmDiskSession[]>([])
  let sessionsNext = $state<string | undefined>()
  let loading = $state(true)
  // The lists of this fork are read. A failed next page keeps this true, because the rows stay.
  let loaded = $state(false)
  let loadingMore = $state(false)
  let error = $state<string | null>(null)
  let selectedDisk = $state<string | null>(null)
  let ctrl: AbortController | null = null
  let summaryReload = $state(0)

  // The attached sessions are read in full, so the live column does not depend on
  // how many session rows the table has loaded.
  let attached = $state<VmDiskSession[]>([])
  const live = $derived(liveSessionByDisk(attached))
  // The reason a typed size is refused. It is empty for a blank or a valid size.
  const growError = $derived.by(() => {
    if (growSizeGiB === '' || growSizeValid) return ''
    if (!/^[1-9]\d{0,5}$/.test(growSizeGiB)) return 'Enter a whole number of GiB, from 1 to 999999.'
    return `The new size must be larger than the current size, ${formatBytes(bytesOf(growTarget?.size))}.`
  })
  const growAttached = $derived(growTarget ? attached.filter((x) => x.disk === growTarget!.id) : [])

  // Reads every attached session of the fork, one page after another. A repeated
  // cursor ends the walk.
  async function listAttached(a: typeof api, signal?: AbortSignal): Promise<VmDiskSession[]> {
    const out: VmDiskSession[] = []
    const seen = new Set<string>()
    let after: string | undefined
    do {
      const p = await a.listSessions({ state: 'attached', limit: PAGE, after }, signal)
      out.push(...(p.items ?? []))
      after = nextCursor(p)
      if (after && seen.has(after)) break
      if (after) seen.add(after)
    } while (after)
    return out
  }

  async function load(a: typeof api) {
    ctrl?.abort()
    const c = ctrl = new AbortController()
    loading = true
    loaded = false
    error = null
    selectedDisk = null
    try {
      const [d, s, att] = await Promise.all([
        a.listDisks({ limit: PAGE }, c.signal),
        a.listSessions({ limit: PAGE }, c.signal),
        listAttached(a, c.signal),
      ])
      if (ctrl !== c) return
      disks = d.items ?? []
      disksNext = nextCursor(d)
      sessions = s.items ?? []
      sessionsNext = nextCursor(s)
      attached = att
      loaded = true
    } catch (e: unknown) {
      if ((e as Error).name === 'AbortError' || ctrl !== c) return
      disks = []
      sessions = []
      attached = []
      error = errorText(e, 'Failed to load VM disks')
    } finally {
      if (ctrl === c) loading = false
    }
  }

  // A reply for a fork that is no longer selected is dropped, so rows of one fork
  // never reach the table of another. A reply of a refresh that a newer one
  // overtook is dropped too, so an older answer never replaces a newer one.
  let refreshSeq = 0
  async function refreshSessions() {
    const a = api
    const seq = ++refreshSeq
    try {
      const [s, att] = await Promise.all([a.listSessions({ limit: PAGE }), listAttached(a)])
      if (a !== api || seq !== refreshSeq) return
      sessions = s.items ?? []
      sessionsNext = nextCursor(s)
      attached = att
    } catch { /* The table keeps its last rows. The next reload shows the error. */ }
  }

  async function moreDisks() {
    if (!disksNext) return
    const a = api
    loadingMore = true
    try {
      const d = await a.listDisks({ limit: PAGE, after: disksNext })
      if (a !== api) return
      disks = [...disks, ...(d.items ?? [])]
      disksNext = nextCursor(d)
    } catch (e: unknown) {
      if (a !== api) return
      error = errorText(e, 'Failed to load more disks')
    } finally {
      loadingMore = false
    }
  }

  async function moreSessions() {
    if (!sessionsNext) return
    const a = api
    try {
      const s = await a.listSessions({ limit: PAGE, after: sessionsNext })
      if (a !== api) return
      sessions = [...sessions, ...(s.items ?? [])]
      sessionsNext = nextCursor(s)
    } catch (e: unknown) {
      if (a !== api) return
      error = errorText(e, 'Failed to load more sessions')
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
    <CardHeader row>
      <CardTitle>Disks{loaded ? ` (${disks.length}${disksNext ? '+' : ''})` : ''}</CardTitle>
      {#if canWrite}
        <Button size="sm" variant="outline" onclick={openCreateDisk}>Add disk</Button>
      {/if}
    </CardHeader>
    <Dialog.Root bind:open={createDiskOpen}>
      <Dialog.Content class="sm:max-w-md">
        <form class="contents" onsubmit={submitDisk}>
          <Dialog.Header>
            <Dialog.Title>Add disk</Dialog.Title>
            <Dialog.Description class="mt-2">Make an empty disk in this fork. The size is the logical size of the disk. Quota counts the data you write.</Dialog.Description>
          </Dialog.Header>
          <div class="space-y-4 py-2">
            <div class="space-y-1.5">
              <Label for="vmdisk-disk-name" class="text-sm font-semibold">Name</Label>
              <Input id="vmdisk-disk-name" bind:value={diskName} maxlength={64} aria-invalid={!diskNameValid}
                aria-describedby="vmdisk-disk-name-hint" />
              <p id="vmdisk-disk-name-hint" class="text-xs {diskNameValid ? 'text-muted-foreground' : 'text-destructive'}">A name from 1 to 64 bytes, unique in this volume.</p>
            </div>
            <div class="space-y-1.5">
              <Label for="vmdisk-disk-size" class="text-sm font-semibold">Size (GiB)</Label>
              <Input id="vmdisk-disk-size" bind:value={diskSizeGiB} inputmode="numeric" placeholder="128"
                aria-invalid={!diskSizeValid} aria-describedby="vmdisk-disk-size-hint" />
              <p id="vmdisk-disk-size-hint" class="text-xs {diskSizeValid ? 'text-muted-foreground' : 'text-destructive'}">Enter a whole number of GiB, from 1 to 999999.</p>
            </div>
            <div class="space-y-1.5">
              <span id="vmdisk-disk-kind" class="text-sm font-semibold">Kind</span>
              <div class="flex gap-2" role="group" aria-labelledby="vmdisk-disk-kind">
                <Button type="button" size="sm" variant={diskKind === 'data' ? 'default' : 'outline'} aria-pressed={diskKind === 'data'} onclick={() => (diskKind = 'data')}>Data</Button>
                <Button type="button" size="sm" variant={diskKind === 'root' ? 'default' : 'outline'} aria-pressed={diskKind === 'root'} onclick={() => (diskKind = 'root')}>Root</Button>
              </div>
            </div>
          </div>
          <Dialog.Footer>
            <Button type="button" variant="outline" onclick={() => (createDiskOpen = false)}>Cancel</Button>
            <Button type="submit" variant="default" disabled={savingDisk || !diskSizeValid || !diskNameValid}>{savingDisk ? 'Adding…' : 'Add disk'}</Button>
          </Dialog.Footer>
        </form>
      </Dialog.Content>
    </Dialog.Root>
    <Dialog.Root open={growTarget !== null} onOpenChange={(o) => { if (!o) growTarget = null }}>
      <Dialog.Content class="sm:max-w-md">
        <form class="contents" onsubmit={submitGrow}>
          <Dialog.Header>
            <Dialog.Title>Grow disk {growTarget?.id}</Dialog.Title>
            <Dialog.Description class="mt-2 text-secondary-foreground">Make the disk larger. The disk must not be attached to a session. The size cannot be made smaller.</Dialog.Description>
          </Dialog.Header>
          <div class="space-y-4 py-2">
            <div class="space-y-1.5">
              <Label for="vmdisk-grow-size" class="text-sm font-semibold">New size (GiB)</Label>
              <Input id="vmdisk-grow-size" bind:value={growSizeGiB} inputmode="numeric" placeholder="256" class="pointer-coarse:h-11"
                aria-invalid={growError !== ''} aria-describedby={growError ? 'vmdisk-grow-size-hint vmdisk-grow-size-error' : 'vmdisk-grow-size-hint'} />
              <p id="vmdisk-grow-size-hint" class="text-xs text-secondary-foreground">
                Current size {formatBytes(bytesOf(growTarget?.size))}. Enter a whole number of GiB, from 1 to 999999, larger than the current size.
              </p>
              {#if growError}
                <p id="vmdisk-grow-size-error" role="alert" class="text-xs text-destructive">{growError}</p>
              {/if}
            </div>
            {#if growRefusal}
              <div role="alert" class="space-y-2 rounded-sm border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-foreground">
                <p>{growRefusal}</p>
                {#if growAttached.length > 0}
                  <ul class="list-disc pl-5">
                    {#each growAttached as x (x.id)}
                      <li>Session <span class="font-mono">{x.id}</span> on host <span class="font-mono">{x.host}</span></li>
                    {/each}
                  </ul>
                {/if}
                <a href="#vmdisk-sessions" class="inline-flex min-h-6 items-center underline pointer-coarse:min-h-11" onclick={() => (growTarget = null)}>Go to sessions</a>
              </div>
            {/if}
          </div>
          <Dialog.Footer>
            <Button type="button" variant="outline" class="pointer-coarse:min-h-11" onclick={() => (growTarget = null)}>Cancel</Button>
            <Button type="submit" variant="default" class="pointer-coarse:min-h-11" disabled={growing || !growSizeValid}>{growing ? 'Growing…' : 'Grow disk'}</Button>
          </Dialog.Footer>
        </form>
      </Dialog.Content>
    </Dialog.Root>
    <Dialog.Root alert open={deleteTarget !== null} onOpenChange={(o) => { if (!o) deleteTarget = null }}>
      <Dialog.Content class="sm:max-w-md">
        <Dialog.Header>
          <Dialog.Title>Delete disk {deleteTarget?.id}</Dialog.Title>
          <Dialog.Description class="mt-2">A locked disk cannot be deleted. A disk used in the last 7 days needs force.</Dialog.Description>
        </Dialog.Header>
        <label class="flex items-center gap-2 text-sm py-2">
          <input type="checkbox" bind:checked={deleteForce} class="size-4" />
          Force, skip the recent-use check
        </label>
        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (deleteTarget = null)}>Cancel</Button>
          <Button type="button" variant="destructive-solid" disabled={deletingDisk} onclick={() => void deleteDisk()}>{deletingDisk ? 'Deleting…' : 'Delete disk'}</Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
    <CardContent class="space-y-3">
      {#if loading}
        <TableSkeleton caption="Loading disks" rows={3} cells={[{ width: 'w-16' }, { width: 'w-16' }, { width: 'w-20' }, { width: 'w-16' }, { width: 'w-32' }, { width: 'w-16' }]}>
          {#snippet header()}
            <TableRow>
              <TableHead class="th-cyber">Disk</TableHead><TableHead class="th-cyber">Kind</TableHead><TableHead class="th-cyber">Size</TableHead>
              <TableHead class="th-cyber">Head</TableHead><TableHead class="th-cyber">Live session</TableHead><TableHead class="th-cyber"><span class="sr-only">Actions</span></TableHead>
            </TableRow>
          {/snippet}
        </TableSkeleton>
      {:else if !loaded}
        <p class="text-sm text-muted-foreground">The disks did not load.</p>
      {:else if disks.length === 0}
        <EmptyState title="No disks" description="This fork has no VM disks yet." />
      {:else}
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
                <TableCell class="text-sm tabular-nums whitespace-nowrap">{formatBytes(bytesOf(d.size))}</TableCell>
                <TableCell class="text-sm font-mono text-muted-foreground hidden md:table-cell">{d.headVersion || '·'}</TableCell>
                <TableCell class="text-sm">
                  {#if s}
                    <span class="font-mono">{s.host}</span> <span class="text-muted-foreground">epoch {s.epoch}</span>
                  {:else}
                    <span class="text-muted-foreground">None</span>
                  {/if}
                </TableCell>
                <TableCell class="text-right">
                  <div class="flex flex-wrap justify-end gap-2">
                    <Button class="pointer-coarse:min-h-11" variant={selectedDisk === d.id ? 'primary' : 'outline'} size="sm"
                      aria-pressed={selectedDisk === d.id}
                      aria-label="Versions of disk {d.id}"
                      onclick={() => (selectedDisk = selectedDisk === d.id ? null : d.id)}>Versions</Button>
                    {#if canWrite}
                      <Button class="pointer-coarse:min-h-11" variant="outline" size="sm" aria-label="Lock disk {d.id}" onclick={() => void setDiskLock(d, true)}>Lock</Button>
                      <Button class="pointer-coarse:min-h-11" variant="outline" size="sm" aria-label="Unlock disk {d.id}" onclick={() => void setDiskLock(d, false)}>Unlock</Button>
                      <Button class="pointer-coarse:min-h-11" variant="outline" size="sm" aria-label="Grow disk {d.id}" onclick={() => openGrowDisk(d)}>Grow</Button>
                    {/if}
                    {#if canOperate && d.kind === 'memory'}
                      <Button class="pointer-coarse:min-h-11" variant="outline" size="sm" aria-label="Delete disk {d.id}" onclick={() => openDeleteDisk(d)}>Delete</Button>
                    {/if}
                  </div>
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

  <VmDiskSessions {api} {sessions} {loading} {loaded} hasMore={!!sessionsNext} {canOperate}
    onMore={moreSessions} onChanged={refreshSessions} />

  <VmDiskHosts api={hostApi} canOperate={canOperate && canWrite} />
</div>
