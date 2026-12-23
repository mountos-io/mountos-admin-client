<script lang="ts">
  import { goto } from '$app/navigation'
  import { useAuditLogs } from '#lib/core/stores/audit.svelte.js'
  import { useAccounts } from '#lib/core/stores/accounts.svelte.js'
  import { useAuth } from '#lib/core/stores/auth.svelte.js'
  import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '#lib/components/ui/table/index.js'
  import { Button } from '#lib/components/ui/button/index.js'
  import { Badge } from '#lib/components/ui/badge/index.js'
  import { Input } from '#lib/components/ui/input/index.js'
  import EmptyState from '#lib/components/shared/EmptyState.svelte'
  import LoadError from '#lib/components/shared/LoadError.svelte'
  import TableSkeleton from '#lib/components/shared/TableSkeleton.svelte'
  import { formatRelative } from '#lib/core/utils/format.js'
  import { getSubjectTextColor } from '#lib/core/utils/subjects.js'
  import { showErrorToast } from '#lib/core/utils/toast.js'
  import FilterPanel from '#lib/components/shared/FilterPanel.svelte'
  import ChevronDown from '@lucide/svelte/icons/chevron-down'
  import ChevronRight from '@lucide/svelte/icons/chevron-right'

  const store = useAuditLogs()
  const accountStore = useAccounts()
  const auth = useAuth()
  const accountId = $derived(accountStore.selectedAccountId)

  let subject = $state('')
  let appliedSubject = $state('')
  let expanded = $state<Set<number>>(new Set())

  // A user-role operator reads only their own trail, so an empty result is the
  // normal first state rather than a filter mistake. Pointing them at filters
  // they never set sends them hunting for a control that will not help.
  const emptyDescription = $derived(
    appliedSubject
      ? 'No entries match the current filters.'
      : auth.isUserRole
        ? 'Your activity appears here once you create or change a volume.'
        : 'No activity recorded for this account yet.',
  )

  $effect(() => {
    if (!auth.loading && !auth.can('auditLogs', 'read')) {
      showErrorToast('Access denied')
      goto('/', { replaceState: true })
      return
    }
    load()
  })

  function load() {
    if (accountId == null) return
    store.fetchLogs({ accountId, subject: appliedSubject || undefined, reset: true }).catch(() => { /* the store has the error */ })
  }

  function userInfo(log: { data?: unknown }): { user_name?: string; user_id?: string } {
    const info = (log.data as { user_info?: { user_name?: string; user_id?: string } } | undefined)?.user_info
    return info ?? {}
  }

  function toggleRow(id: number) {
    const next = new Set(expanded)
    next.has(id) ? next.delete(id) : next.add(id)
    expanded = next
  }

  function applyFilter() {
    appliedSubject = subject
  }

  function loadMore() {
    if (accountId == null) return
    store.fetchLogs({ accountId, subject: appliedSubject || undefined }).catch(() => { /* the store has the error */ })
  }
</script>

<svelte:head><title>Audit Logs · mountOS Admin</title></svelte:head>

<div class="space-y-4">
  <h1 class="min-w-0 text-2xl font-bold tracking-tight wrap-anywhere">Audit Logs</h1>

  <FilterPanel class="max-w-full">
    <div class="flex-1 max-w-sm">
      <Input bind:value={subject} placeholder="Filter by subject..." aria-label="Filter by subject" onkeydown={(e: KeyboardEvent) => e.key === 'Enter' && applyFilter()} />
    </div>
    <Button variant="primary" size="sm" onclick={applyFilter}>Filter</Button>
  </FilterPanel>

  {#snippet headerRow()}
    <TableRow>
      <TableHead class="w-8"><span class="sr-only">Details</span></TableHead>
      <TableHead class="th-cyber">Title</TableHead>
      <TableHead class="th-cyber">Subject</TableHead>
      <TableHead class="th-cyber">Result</TableHead>
      <TableHead class="th-cyber">By</TableHead>
      <TableHead class="th-cyber">When</TableHead>
    </TableRow>
  {/snippet}

  {#if store.loading && store.logs.length === 0}
    <TableSkeleton
      header={headerRow}
      caption="Loading audit logs"
      cells={[
        { width: 'w-4' },
        { width: 'w-48' },
        { width: 'w-20', height: 'h-5' },
        { width: 'w-12', height: 'h-5' },
        { width: 'w-24' },
        { width: 'w-20' },
      ]}
    />
  {:else if store.error && store.logs.length === 0}
    <LoadError message={store.error} onRetry={load} />
  {:else if store.logs.length === 0}
    <EmptyState title="No audit logs" description={emptyDescription} />
  {:else}
    <Table containerLabel="Audit logs">
      <TableHeader>
        {@render headerRow()}
      </TableHeader>
      <TableBody>
        {#each store.logs as log (log.id)}
          <TableRow>
            <TableCell class="text-muted-foreground">
              <button type="button" class="inline-flex items-center justify-center p-2 min-h-[44px] min-w-[44px] sm:min-h-6 sm:min-w-6 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-expanded={expanded.has(log.id)} aria-controls={expanded.has(log.id) ? `audit-detail-${log.id}` : undefined} aria-label="Toggle details for {log.title}" onclick={() => toggleRow(log.id)}>{#if expanded.has(log.id)}<ChevronDown class="h-4 w-4" aria-hidden="true" />{:else}<ChevronRight class="h-4 w-4" aria-hidden="true" />{/if}</button>
            </TableCell>
            <TableCell class="font-medium">{log.title}</TableCell>
            <TableCell>
              {#if log.subject}
                <span class="audit-subject" style="--sc: {getSubjectTextColor(log.subject)}">{log.subject}</span>
              {:else}
                <span class="text-sm text-muted-foreground">·</span>
              {/if}
            </TableCell>
            <TableCell><Badge variant={log.success ? 'default' : 'destructive'}>{log.success ? 'OK' : 'Fail'}</Badge></TableCell>
            <TableCell class="text-sm text-muted-foreground">{userInfo(log).user_name || log.createdBy || userInfo(log).user_id || '·'}</TableCell>
            <TableCell class="text-sm text-muted-foreground">{log.createdAt ? formatRelative(log.createdAt) : '·'}</TableCell>
          </TableRow>
          {#if expanded.has(log.id)}
            <TableRow>
              <TableCell></TableCell>
              <TableCell colspan={5}>
                <div id="audit-detail-{log.id}" class="audit-detail space-y-3 py-3">
                  {#if log.description}
                    <div class="audit-desc">{log.description}</div>
                  {/if}
                  {#if log.data}
                    <div class="audit-data-wrap corner-brackets">
                      <pre class="audit-data">{JSON.stringify(log.data, null, 2)}</pre>
                    </div>
                  {/if}
                </div>
              </TableCell>
            </TableRow>
          {/if}
        {/each}
      </TableBody>
    </Table>
    {#if store.error}
      <LoadError compact message={store.error} onRetry={loadMore} />
    {:else if store.hasMore}
      <div class="flex justify-center pt-2">
        <Button variant="outline" size="sm" disabled={store.loading} onclick={loadMore}>
          {store.loading ? 'Loading...' : 'Load More'}
        </Button>
      </div>
    {/if}
  {/if}
</div>

<style>
  .audit-desc {
    font-family: var(--font-mono);
    font-size: 1rem;
    letter-spacing: 0.04em;
    color: var(--primary);
    position: relative;
    padding: 0.375rem 0.75rem;
    background: color-mix(in oklch, var(--card) 94%, var(--primary));
    clip-path: polygon(0 0, 100% 0, 100% calc(100% - 4px), calc(100% - 4px) 100%, 0 100%);
  }

  .audit-desc::before {
    content: "//";
    color: var(--muted-foreground);
    margin-right: 0.5rem;
  }

  .audit-desc::after {
    content: "";
    position: absolute;
    bottom: 0;
    left: 0;
    width: 40%;
    height: 1px;
    background: var(--primary);
    opacity: 0.4;
  }

  .audit-data-wrap {
    position: relative;
    border: 1px solid var(--border);
    border-radius: 0;
    background: var(--card);
  }

  .audit-data {
    font-size: 1rem;
    padding: 0.75rem 1rem;
    overflow-x: auto;
    max-height: 12rem;
    overflow-y: auto;
    border-radius: 0;
    color: var(--card-foreground);
    background: transparent;
    position: relative;
    line-height: 1.6;
  }

  :global(.dark) .audit-desc {
    background: color-mix(in oklch, var(--card) 92%, var(--primary));
  }

  .audit-subject {
    display: inline-block;
    font-family: var(--font-mono);
    font-size: 1rem;
    text-transform: uppercase;
    /* Matches .th-cyber: 0.1em, not 0.2em, because tracking scales with size
       and the wider value inflates the chip for no legibility gain. */
    letter-spacing: 0.1em;
    padding: 0.125rem 0.375rem;
    border: 1px solid var(--sc);
    border-radius: 0;
    color: color-mix(in oklch, var(--sc) 80%, black);
    background: color-mix(in oklch, var(--sc) 15%, transparent);
  }

  :global(.dark) .audit-subject {
    color: var(--sc);
    background: color-mix(in oklch, var(--sc) 10%, transparent);
  }
</style>
