<script lang="ts">
  import { Card, CardHeader, CardTitle, CardContent } from '#lib/components/ui/card/index.js'
  import { Button } from '#lib/components/ui/button/index.js'
  import { Badge } from '#lib/components/ui/badge/index.js'
  import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '#lib/components/ui/table/index.js'
  import EmptyState from '#lib/components/shared/EmptyState.svelte'
  import ConfirmDialog from '#lib/components/shared/ConfirmDialog.svelte'
  import type { VmDiskApi, VmDiskSession } from '#lib/core/api/vmdisk.js'
  import { canDetach, canDiscard, microsToDate, sessionStateVariant } from '#lib/core/utils/vmdisk.js'
  import { formatDate, formatRelative } from '#lib/core/utils/format.js'
  import { showSuccessToast } from '#lib/core/utils/toast.js'

  // canOperate: the caller may detach or discard. Other roles see no action.
  let { api, sessions, loading, loaded, hasMore, canOperate, onMore, onChanged }: {
    api: VmDiskApi
    sessions: VmDiskSession[]
    loading: boolean
    /** False until the sessions are read. The list is then not known, which is not the same as empty. */
    loaded: boolean
    hasMore: boolean
    canOperate: boolean
    onMore: () => void
    onChanged: () => void
  } = $props()

  let target = $state<VmDiskSession | null>(null)
  let action = $state<'detach' | 'discard'>('detach')
  let open = $state(false)

  function ask(s: VmDiskSession, a: 'detach' | 'discard') {
    target = s
    action = a
    open = true
  }

  async function run() {
    if (!target) return
    const t = target
    try {
      if (action === 'detach') await api.detachSession(t.id, t.epoch)
      else await api.discardSession(t.id, t.epoch)
    } catch (e) {
      // A stale epoch or a changed state shows as a refusal. Reload so the table shows the live session.
      onChanged()
      throw e
    }
    showSuccessToast(action === 'detach' ? `Session ${t.id} detached` : `Session ${t.id} discarded`)
    onChanged()
  }

  const text = $derived(action === 'detach'
    ? `Detach session ${target?.id ?? ''} on host ${target?.host ?? ''}? The host loses the disk. Use this only when the host is gone or stuck.`
    : `Discard session ${target?.id ?? ''} on host ${target?.host ?? ''}? Its unsaved writes are dropped and cannot be recovered.`)
</script>

<Card id="vmdisk-sessions">
  <CardHeader><CardTitle>Sessions{loaded ? ` (${sessions.length}${hasMore ? '+' : ''})` : ''}</CardTitle></CardHeader>
  <CardContent class="space-y-3">
    {#if !loading && !loaded}
      <p class="text-sm text-muted-foreground">The sessions did not load.</p>
    {:else if !loading && sessions.length === 0}
      <EmptyState title="No sessions" description="No host has attached a disk of this fork." />
    {:else if sessions.length > 0}
      <Table containerLabel="Disk sessions">
        <TableHeader>
          <TableRow>
            <TableHead class="th-cyber">Session</TableHead>
            <TableHead class="th-cyber">Disk</TableHead>
            <TableHead class="th-cyber">State</TableHead>
            <TableHead class="th-cyber">Host</TableHead>
            <TableHead class="th-cyber">Epoch</TableHead>
            <TableHead class="th-cyber hidden md:table-cell">Mode</TableHead>
            <TableHead class="th-cyber hidden lg:table-cell">Updated</TableHead>
            {#if canOperate}<TableHead class="th-cyber"><span class="sr-only">Actions</span></TableHead>{/if}
          </TableRow>
        </TableHeader>
        <TableBody>
          {#each sessions as s (s.id)}
            {@const updated = microsToDate(s.updatedAt)}
            <TableRow>
              <TableCell class="text-sm font-mono">{s.id}</TableCell>
              <TableCell class="text-sm font-mono">{s.disk}</TableCell>
              <TableCell>
                <div class="flex flex-wrap items-center gap-1">
                  <Badge variant={sessionStateVariant(s.state)}>{s.state}</Badge>
                  {#if s.readOnly}<Badge variant="outline">read only</Badge>{/if}
                </div>
              </TableCell>
              <TableCell class="text-sm font-mono break-all">{s.host || '·'}</TableCell>
              <TableCell class="text-sm tabular-nums">{s.epoch}</TableCell>
              <TableCell class="text-sm text-muted-foreground hidden md:table-cell">{s.mode}</TableCell>
              <TableCell class="text-sm text-muted-foreground whitespace-nowrap hidden lg:table-cell" title={updated ? formatDate(updated) : undefined}>{updated ? formatRelative(updated) : '·'}</TableCell>
              {#if canOperate}
                <TableCell class="text-right whitespace-nowrap">
                  <Button variant="outline" size="sm" disabled={!canDetach(s)} aria-label="Detach session {s.id}" onclick={() => ask(s, 'detach')}>Detach</Button>
                  <Button variant="outline" size="sm" disabled={!canDiscard(s)} aria-label="Discard session {s.id}" onclick={() => ask(s, 'discard')}>Discard</Button>
                </TableCell>
              {/if}
            </TableRow>
          {/each}
        </TableBody>
      </Table>
      {#if hasMore}
        <Button variant="outline" size="sm" onclick={onMore}>Load more sessions</Button>
      {/if}
    {/if}
  </CardContent>
</Card>

<ConfirmDialog bind:open variant="destructive" confirmLabel={action === 'detach' ? 'Detach' : 'Discard'}
  title={action === 'detach' ? 'Detach session' : 'Discard session'} description={text} onConfirm={run} />
