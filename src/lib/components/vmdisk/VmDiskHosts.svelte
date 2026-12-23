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
  import ConfirmDialog from '#lib/components/shared/ConfirmDialog.svelte'
  import Check from '@lucide/svelte/icons/check'
  import Copy from '@lucide/svelte/icons/copy'
  import ShieldAlert from '@lucide/svelte/icons/shield-alert'
  import type { VmDiskHost, VmDiskHostApi, VmDiskHostCredentials } from '#lib/core/api/vmdisk.js'
  import { copyText } from '#lib/core/utils/clipboard.js'
  import { formatDate, formatRelative } from '#lib/core/utils/format.js'
  import { handleApiError, showErrorToast, showSuccessToast } from '#lib/core/utils/toast.js'
  import { errorText } from '#lib/core/utils/message.js'

  // canOperate: the caller may enrol and revoke (system admin, active volume).
  // Other roles see the list only.
  let { api, canOperate }: { api: VmDiskHostApi; canOperate: boolean } = $props()

  const MAX_NAME = 64

  let hosts = $state<VmDiskHost[]>([])
  let loading = $state(true)
  let error = $state<string | null>(null)

  let enrolOpen = $state(false)
  let name = $state('')
  let saving = $state(false)
  // The secret lives in this variable only while the dialog is open. It is
  // never logged, stored or put in a URL.
  let credentials = $state<VmDiskHostCredentials | null>(null)
  let copiedField = $state<string | null>(null)
  let revokeTarget = $state<VmDiskHost | null>(null)
  let revokeOpen = $state(false)

  const nameTooLong = $derived([...name.trim()].length > MAX_NAME)

  function time(t: string | undefined): Date | null {
    if (!t) return null
    const d = new Date(t)
    return Number.isNaN(d.getTime()) ? null : d
  }

  async function load() {
    loading = true
    error = null
    try {
      const r = await api.listHosts()
      hosts = r.hosts ?? []
    } catch (e: unknown) {
      hosts = []
      error = errorText(e, 'Failed to load hosts')
    } finally {
      loading = false
    }
  }

  async function enrol() {
    saving = true
    try {
      credentials = await api.enrolHost(name.trim() || undefined)
      enrolOpen = false
      await load()
    } catch (e: unknown) {
      handleApiError(e, 'Failed to enrol host')
    } finally {
      saving = false
    }
  }

  async function revoke() {
    if (!revokeTarget) return
    const t = revokeTarget
    await api.revokeHost(t.hostId)
    showSuccessToast(`Host ${t.hostId} revoked`)
    await load()
  }

  async function copy(text: string, field: string) {
    if (await copyText(text)) {
      copiedField = field
      setTimeout(() => { if (copiedField === field) copiedField = null }, 1500)
    } else {
      showErrorToast('Failed to copy')
    }
  }

  function closeCredentials() {
    credentials = null
    copiedField = null
  }

  $effect(() => { void load() })
</script>

<Card>
  <CardHeader row>
    <CardTitle>Hosts{loading || error ? '' : ` (${hosts.length})`}</CardTitle>
    {#if canOperate}
      <Button size="sm" variant="outline" onclick={() => { name = ''; enrolOpen = true }}>Enrol host</Button>
    {/if}
  </CardHeader>
  <CardContent class="space-y-3">
    {#if loading}
      <TableSkeleton caption="Loading hosts" rows={3} cells={[{ width: 'w-12' }, { width: 'w-32' }, { width: 'w-24' }, { width: 'w-16' }]}>
        {#snippet header()}
          <TableRow>
            <TableHead class="th-cyber">Host</TableHead><TableHead class="th-cyber">Name</TableHead>
            <TableHead class="th-cyber">Key</TableHead><TableHead class="th-cyber">State</TableHead>
          </TableRow>
        {/snippet}
      </TableSkeleton>
    {:else if error}
      <div role="alert" class="flex flex-wrap items-center gap-3 text-sm text-destructive">
        <span>{error}</span>
        <Button variant="outline" size="sm" onclick={load}>Retry</Button>
      </div>
    {:else if hosts.length === 0}
      <EmptyState title="No hosts" description="A host needs an enrolled key pair before it can attach a disk." />
    {:else}
      <Table containerLabel="Enrolled hosts">
        <TableHeader>
          <TableRow>
            <TableHead class="th-cyber">Host</TableHead>
            <TableHead class="th-cyber">Name</TableHead>
            <TableHead class="th-cyber hidden md:table-cell">Key</TableHead>
            <TableHead class="th-cyber">State</TableHead>
            <TableHead class="th-cyber hidden lg:table-cell">Enrolled</TableHead>
            {#if canOperate}<TableHead class="th-cyber"><span class="sr-only">Actions</span></TableHead>{/if}
          </TableRow>
        </TableHeader>
        <TableBody>
          {#each hosts as h (h.hostId)}
            {@const created = time(h.createdAt)}
            {@const revoked = time(h.revokedAt)}
            <TableRow>
              <TableCell class="text-sm font-mono">{h.hostId}</TableCell>
              <TableCell class="text-sm break-all">{h.name || '·'}</TableCell>
              <TableCell class="text-sm font-mono text-muted-foreground break-all hidden md:table-cell">{h.apiKey}</TableCell>
              <TableCell>
                {#if h.revokedAt}
                  <Badge variant="outline" title={revoked ? formatDate(revoked) : undefined}>Revoked</Badge>
                {:else}
                  <Badge variant="success">Live</Badge>
                {/if}
              </TableCell>
              <TableCell class="text-sm text-muted-foreground whitespace-nowrap hidden lg:table-cell" title={created ? formatDate(created) : undefined}>{created ? formatRelative(created) : '·'}</TableCell>
              {#if canOperate}
                <TableCell class="text-right whitespace-nowrap">
                  <Button variant="outline" size="sm" disabled={!!h.revokedAt} aria-label="Revoke host {h.hostId}"
                    onclick={() => { revokeTarget = h; revokeOpen = true }}>Revoke</Button>
                </TableCell>
              {/if}
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    {/if}
  </CardContent>
</Card>

<Dialog.Root bind:open={enrolOpen}>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>Enrol host</Dialog.Title>
      <Dialog.Description class="mt-2">Makes a host id and a key pair for one host. The secret shows once.</Dialog.Description>
    </Dialog.Header>
    <div class="space-y-1.5 py-2">
      <Label for="vmdisk-host-name" class="text-sm font-semibold">Name (optional)</Label>
      <Input id="vmdisk-host-name" bind:value={name} placeholder="node-a" aria-invalid={nameTooLong}
        autocomplete="off" onkeydown={(e) => { if (e.key === 'Enter' && !saving && !nameTooLong) void enrol() }} />
      {#if nameTooLong}
        <p class="text-xs text-destructive">A name has at most {MAX_NAME} characters.</p>
      {/if}
    </div>
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (enrolOpen = false)}>Cancel</Button>
      <Button variant="default" disabled={saving || nameTooLong} onclick={enrol}>{saving ? 'Enrolling…' : 'Enrol'}</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root open={credentials !== null} onOpenChange={(o) => { if (!o) closeCredentials() }}>
  <Dialog.Content class="cyberpunk-skewed sm:max-w-lg p-0 gap-0 border-none"
    showCloseButton={false}
    interactOutsideBehavior="ignore"
    escapeKeydownBehavior="ignore">
    <div class="cyberpunk-skewed-inner flex flex-col gap-4">
      <div class="flex items-start gap-3">
        <ShieldAlert class="size-5 shrink-0 text-warning mt-0.5" />
        <div class="flex flex-col gap-1">
          <Dialog.Title class="text-base font-semibold tracking-tight">Host enrolled</Dialog.Title>
          <Dialog.Description class="text-sm text-muted-foreground leading-relaxed">
            Copy and store the key pair now. The secret is not shown again. Give it to the host agent only.
          </Dialog.Description>
        </div>
      </div>
      {#if credentials}
        {@const c = credentials}
        <div class="space-y-3">
          {#each [{ field: 'host', label: 'Host id', value: c.hostId }, { field: 'key', label: 'API key', value: c.apiKey }, { field: 'secret', label: 'API secret', value: c.apiSecret }] as f (f.field)}
            <div class="space-y-1">
              <span class="text-xs uppercase tracking-wider font-semibold text-muted-foreground">{f.label}</span>
              <div class="flex items-center gap-2">
                <code class="flex-1 font-mono text-sm break-all bg-muted/50 rounded-sm px-2.5 py-1.5 border select-all">{f.value}</code>
                <button type="button"
                  class="shrink-0 size-11 inline-flex items-center justify-center rounded-sm text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
                  onclick={() => copy(f.value, f.field)}
                  aria-label="Copy {f.label.toLowerCase()}">
                  {#if copiedField === f.field}
                    <Check class="size-4 text-success" />
                  {:else}
                    <Copy class="size-4" />
                  {/if}
                </button>
              </div>
            </div>
          {/each}
        </div>
      {/if}
      <span class="sr-only" role="status" aria-live="polite">{copiedField ? 'Copied' : ''}</span>
      <div class="pt-2 flex justify-end">
        <Button variant="primary" class="cyberpunk-skewed-sm" onclick={closeCredentials}>Done</Button>
      </div>
    </div>
  </Dialog.Content>
</Dialog.Root>

<ConfirmDialog bind:open={revokeOpen} variant="destructive" confirmLabel="Revoke"
  title="Revoke host"
  description={`Revoke host ${revokeTarget?.hostId ?? ''}${revokeTarget?.name ? ` (${revokeTarget.name})` : ''}? Its key stops working at once, its connections close, and its reads of volume data end within five minutes. The host id is never reused.`}
  onConfirm={revoke} />
