<script lang="ts">
  import { goto } from '$app/navigation'
  import { useAccounts } from '#lib/core/stores/accounts.svelte.js'
  import { useAuth } from '#lib/core/stores/auth.svelte.js'
  import { usePreferences } from '#lib/stores/preferences.svelte.js'
  import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '#lib/components/ui/table/index.js'
  import { Button } from '#lib/components/ui/button/index.js'
  import StatusBadge from '#lib/components/shared/StatusBadge.svelte'
  import Pagination from '#lib/components/shared/Pagination.svelte'
  import EmptyState from '#lib/components/shared/EmptyState.svelte'
  import LoadError from '#lib/components/shared/LoadError.svelte'
  import TableSkeleton from '#lib/components/shared/TableSkeleton.svelte'
  import { formatDate } from '#lib/core/utils/format.js'
  import { showErrorToast } from '#lib/core/utils/toast.js'
  import PageHeader from '#lib/components/shared/PageHeader.svelte'
  import FilterPanel from '#lib/components/shared/FilterPanel.svelte'
  import FilterSelect from '#lib/components/shared/FilterSelect.svelte'
  import Plus from '@lucide/svelte/icons/plus'
  import Pencil from '@lucide/svelte/icons/pencil'
  import ArrowRightLeft from '@lucide/svelte/icons/arrow-right-left'

  const store = useAccounts()
  const auth = useAuth()
  const prefs = usePreferences()

  let statusFilter = $state<'active' | 'inactive' | 'all'>('active')
  const statusOptions = [
    { value: 'active', label: 'Active' },
    { value: 'inactive', label: 'Inactive' },
    { value: 'all', label: 'All' },
  ]
  const hasFilter = $derived(statusFilter !== 'active')

  $effect(() => {
    if (!auth.loading && !auth.can('accounts', 'read')) {
      showErrorToast('Access denied')
      goto('/', { replaceState: true })
      return
    }
    load()
  })

  function load() {
    store.fetchAccounts({
      page: 1,
      limit: prefs.pageSize,
      isActive: statusFilter === 'all' ? undefined : statusFilter === 'active',
    }).catch(() => { /* the store has the error */ })
  }
</script>

<svelte:head><title>Accounts · mountOS Admin</title></svelte:head>

<div class="space-y-4">
  <PageHeader title="Accounts" action={auth.can('accounts', 'create') ? { label: 'Create Account', href: '/accounts/create', icon: Plus } : undefined} />

  <FilterPanel class="max-w-full">
    <FilterSelect
      options={statusOptions}
      value={statusFilter}
      placeholder="Active"
      label="Filter by status"
      onchange={(v) => (statusFilter = v as 'active' | 'inactive' | 'all')}
    />
  </FilterPanel>

  {#snippet headerRow()}
    <TableRow>
      <TableHead class="th-cyber">Name</TableHead>
      <TableHead class="th-cyber">Status</TableHead>
      <TableHead class="th-cyber">Created</TableHead>
      <TableHead class="w-auto"><span class="sr-only">Actions</span></TableHead>
    </TableRow>
  {/snippet}

  {#if store.loading}
    <TableSkeleton
      header={headerRow}
      caption="Loading accounts"
      cells={[
        { width: 'w-40' },
        { width: 'w-16', height: 'h-5' },
        { width: 'w-24' },
        { width: 'w-16' },
      ]}
    />
  {:else if store.error}
    <LoadError message={store.error} onRetry={load} />
  {:else if store.accounts.length === 0}
    <EmptyState title="No accounts" description={hasFilter ? 'No accounts match the current filter.' : 'No accounts have been created yet.'} action={!hasFilter && auth.can('accounts', 'create') ? { label: 'Create Account', href: '/accounts/create' } : undefined} />
  {:else}
    <Table containerLabel="Accounts">
      <caption class="sr-only">Accounts</caption>
      <TableHeader>
        {@render headerRow()}
      </TableHeader>
      <TableBody>
        {#each store.accounts as account (account.id)}
          <TableRow class={account.isActive ? '' : 'bg-muted/40'} aria-label="Account {account.name}{account.isActive ? '' : ', deactivated'}">
            <TableCell class="font-medium max-w-[12.5rem]">
              <a href="/accounts/{account.id}" class="hover:text-primary truncate block transition-colors" title={account.name}>{account.name}</a>
            </TableCell>
            <TableCell><StatusBadge active={account.isActive} locked={account.locked} /></TableCell>
            <TableCell class="text-muted-foreground">{formatDate(account.createdAt)}</TableCell>
            <TableCell>
              <div class="flex justify-end gap-1">
                {#if auth.can('accounts', 'update')}
                  <Button variant="ghost" size="sm" class="min-h-[44px] min-w-[44px] sm:min-h-8 sm:min-w-8" href="/accounts/{account.id}?edit" title="Edit" aria-label="Edit">
                    <Pencil class="size-3.5" aria-hidden="true" />
                  </Button>
                {/if}
                {#if account.id !== store.selectedAccountId}
                  <Button
                    variant="ghost" size="sm" class="min-h-[44px] min-w-[44px] sm:min-h-8 sm:min-w-8"
                    title="Switch to this account" aria-label="Switch to this account"
                    onclick={() => store.selectAccount(account.id)}
                  >
                    <ArrowRightLeft class="size-3.5" aria-hidden="true" />
                  </Button>
                {/if}
              </div>
            </TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
    <Pagination currentPage={store.currentPage} totalPages={store.totalPages} onPageChange={(p) => store.fetchAccounts({
      page: p,
      limit: prefs.pageSize,
      isActive: statusFilter === 'all' ? undefined : statusFilter === 'active',
    })} />
  {/if}
</div>

