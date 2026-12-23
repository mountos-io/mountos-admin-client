<script lang="ts">
  import { goto } from '$app/navigation'
  import { useVolumes } from '#lib/core/stores/volumes.svelte.js'
  import { useAccounts } from '#lib/core/stores/accounts.svelte.js'
  import { useRegions } from '#lib/core/stores/regions.svelte.js'
  import { useClusters } from '#lib/core/stores/clusters.svelte.js'
  import { useStorages } from '#lib/core/stores/storages.svelte.js'
  import { useAuth } from '#lib/core/stores/auth.svelte.js'
  import { usePreferences } from '#lib/stores/preferences.svelte.js'
  import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '#lib/components/ui/table/index.js'
  import StatusBadge from '#lib/components/shared/StatusBadge.svelte'
  import { Badge } from '#lib/components/ui/badge/index.js'
  import FilterSelect from '#lib/components/shared/FilterSelect.svelte'
  import { Checkbox } from '#lib/components/ui/checkbox/index.js'
  import Pagination from '#lib/components/shared/Pagination.svelte'
  import EmptyState from '#lib/components/shared/EmptyState.svelte'
  import LoadError from '#lib/components/shared/LoadError.svelte'
  import TableSkeleton from '#lib/components/shared/TableSkeleton.svelte'
  import { formatBytes, formatQuota } from '#lib/core/utils/format.js'
  import { showErrorToast } from '#lib/core/utils/toast.js'
  import VolumeTypeBadge from '#lib/components/shared/VolumeTypeBadge.svelte'
  import { VOLUME_TYPE_OPTIONS } from '#lib/core/utils/volume-type.js'
  import { HUB_REGION_NAME } from '#lib/core/constants.js'
  import PageHeader from '#lib/components/shared/PageHeader.svelte'
  import FilterPanel from '#lib/components/shared/FilterPanel.svelte'
  import Plus from '@lucide/svelte/icons/plus'
  import Lock from '@lucide/svelte/icons/lock'
  import Shield from '@lucide/svelte/icons/shield-check'
  import InfoTip from '#lib/components/shared/InfoTip.svelte'

  const volumeStore = useVolumes()
  const accountStore = useAccounts()
  const regionStore = useRegions()
  const clusterStore = useClusters()
  const storageStore = useStorages()
  const auth = useAuth()
  const prefs = usePreferences()
  const accountId = $derived(accountStore.selectedAccountId)

  let selectedRegionId = $state('')
  let selectedClusterId = $state('')
  let selectedStorageId = $state('')
  let selectedVolumeType = $state('')
  // 'active' (default) | 'inactive' | 'all'.  'active' maps to isActive=true,
  // 'inactive' to isActive=false, 'all' to omitting the param (server returns both).
  let statusFilter = $state<'active' | 'inactive' | 'all'>('active')
  let lockedOnly = $state(false)

  const hubRegionIds = $derived(
    new Set(regionStore.regions.filter(r => r.name === HUB_REGION_NAME).map(r => r.id))
  )

  const isHubSelected = $derived(selectedRegionId !== '' && hubRegionIds.has(Number(selectedRegionId)))
  const canCreate = $derived(auth.can('volumes', 'create') && !isHubSelected)

  const regionOptions = $derived([
    { value: '', label: 'Any region' },
    ...regionStore.regions
      .filter(r => r.name.toLowerCase() !== 'hub')
      .map(r => ({ value: String(r.id), label: r.name })),
  ])

  // Cluster filter is dependent on the selected region. If no region is
  // selected we hide the dropdown entirely; clusters don't span regions so
  // a global cluster-id filter would be misleading.
  const clusterOptions = $derived(
    selectedRegionId
      ? [{ value: '', label: 'Any cluster' }].concat(
          clusterStore.clustersFor(Number(selectedRegionId)).map(c => ({ value: String(c.id), label: c.name })),
        )
      : [],
  )

  const clusterError = $derived(selectedRegionId ? clusterStore.errorFor(Number(selectedRegionId)) : '')

  const storageOptions = $derived([
    { value: '', label: 'Any storage' },
    ...storageStore.storages
      .filter(s => !hubRegionIds.has(s.regionInfo.id))
      .filter(s => !selectedRegionId || s.regionInfo.id === Number(selectedRegionId))
      .map(s => ({ value: String(s.id), label: s.name })),
  ])

  const volumeTypeOptions = [{ value: '', label: 'Any type' }, ...VOLUME_TYPE_OPTIONS]

  const statusOptions = [
    { value: 'active', label: 'Active' },
    { value: 'inactive', label: 'Inactive' },
    { value: 'all', label: 'All' },
  ]

  const hasFilter = $derived(
    selectedRegionId !== '' || selectedClusterId !== '' || selectedStorageId !== '' || selectedVolumeType !== '' ||
    statusFilter !== 'active' || lockedOnly
  )

  function refetch(page = 1) {
    if (!accountId) return
    volumeStore.fetchVolumes({
      accountId,
      page,
      limit: prefs.pageSize,
      regionId: selectedRegionId ? Number(selectedRegionId) : undefined,
      metadataClusterId: selectedClusterId ? Number(selectedClusterId) : undefined,
      storageId: selectedStorageId ? Number(selectedStorageId) : undefined,
      volumeType: selectedVolumeType || undefined,
      locked: lockedOnly || undefined,
      isActive: statusFilter === 'all' ? undefined : statusFilter === 'active',
    }).catch(() => { /* the store has the error */ })
  }

  function onRegionChange(v: string) {
    selectedRegionId = v
    // Reset the cluster filter when region changes; load the new region's
    // clusters so the dependent dropdown has options before the user opens it.
    selectedClusterId = ''
    if (v) clusterStore.fetchClusters(Number(v)).catch(() => { /* the store has the error */ })
    if (v && selectedStorageId) {
      const s = storageStore.storages.find(s => String(s.id) === selectedStorageId)
      if (s && s.regionInfo.id !== Number(v)) selectedStorageId = ''
    }
  }

  function onClusterChange(v: string) {
    selectedClusterId = v
  }

  function onStorageChange(v: string) {
    selectedStorageId = v
  }

  function onVolumeTypeChange(v: string) {
    selectedVolumeType = v
  }

  function onStatusChange(v: string) {
    statusFilter = v as 'active' | 'inactive' | 'all'
  }

  let filtersLoadedFor: number | null = null
  $effect(() => {
    if (!auth.loading && !auth.can('volumes', 'read')) {
      showErrorToast('Access denied')
      goto('/', { replaceState: true })
      return
    }
    if (accountId) {
      if (filtersLoadedFor !== accountId) {
        regionStore.fetchRegions(accountId, { page: 1, limit: 100 }).catch(() => { /* the store has the error */ })
        storageStore.fetchStorages({ accountId, page: 1, limit: 100 }).catch(() => { /* the store has the error */ })
        filtersLoadedFor = accountId
      }
      // Refetch on any filter change (tracked via reactive reads).
      void selectedRegionId; void selectedClusterId; void selectedStorageId; void selectedVolumeType
      void statusFilter; void lockedOnly
      refetch()
    }
  })
</script>

<svelte:head>
  <title>Volumes · mountOS Admin</title>
</svelte:head>

<div class="space-y-4">
  <PageHeader title="Volumes" action={accountId && canCreate ? { label: 'Create Volume', href: '/volumes/create', icon: Plus } : undefined} />
  {#if !accountId}
    <EmptyState title="Select an account" description="Choose an account to view its volumes." />
  {:else}
    <fieldset>
      <legend class="sr-only">Volume filters</legend>
      <FilterPanel class="max-w-full text-base">
        <FilterSelect class="text-base"
          options={regionOptions}
          value={selectedRegionId}
          placeholder="Any region"
          label="Filter by region"
          loadError={regionStore.error}
          onRetry={() => { if (accountId) regionStore.fetchRegions(accountId, { page: 1, limit: 100 }).catch(() => { /* the store has the error */ }) }}
          onchange={onRegionChange}
        />
        {#if clusterOptions.length > 1 || clusterError}
          <FilterSelect class="text-base"
            options={clusterOptions}
            value={selectedClusterId}
            placeholder="Any cluster"
            label="Filter by cluster"
            loadError={clusterError}
            onRetry={() => { clusterStore.fetchClusters(Number(selectedRegionId)).catch(() => { /* the store has the error */ }) }}
            onchange={onClusterChange}
          />
        {/if}
        <FilterSelect class="text-base"
          options={storageOptions}
          value={selectedStorageId}
          placeholder="Any storage"
          label="Filter by storage"
          loadError={storageStore.error}
          onRetry={() => { if (accountId) storageStore.fetchStorages({ accountId, page: 1, limit: 100 }).catch(() => { /* the store has the error */ }) }}
          onchange={onStorageChange}
        />
        <FilterSelect class="text-base"
          options={volumeTypeOptions}
          value={selectedVolumeType}
          placeholder="Any type"
          label="Filter by volume type"
          onchange={onVolumeTypeChange}
        />
        <FilterSelect class="text-base"
          options={statusOptions}
          value={statusFilter}
          placeholder="Active"
          label="Filter by status"
          onchange={onStatusChange}
        />
        <Checkbox bind:checked={lockedOnly} label="Locked only" aria-controls={volumeStore.volumes.length > 0 ? 'volumes-table' : undefined} />
      </FilterPanel>
    </fieldset>
    {#snippet headerRow()}
      <TableRow>
        <TableHead class="th-cyber">Name</TableHead>
        <TableHead class="th-cyber">Type</TableHead>
        <TableHead class="th-cyber hidden sm:table-cell">Kind</TableHead>
        <TableHead class="th-cyber hidden lg:table-cell">Region</TableHead>
        <TableHead class="th-cyber hidden lg:table-cell">Cluster</TableHead>
        <TableHead class="th-cyber hidden lg:table-cell">Storage</TableHead>
        <TableHead class="th-cyber w-10"><span class="sr-only">Lock</span></TableHead>
        <TableHead class="th-cyber w-10"><span class="sr-only">Encryption</span></TableHead>
        <TableHead class="th-cyber hidden md:table-cell">
          <span class="inline-flex items-center gap-1">
            Live
            <InfoTip label="Live" text={"Total live files in this volume.\n\nThis total can exceed volume size due to **clones**, **hard links**, and **sparse files**."} />
          </span>
        </TableHead>
        <TableHead class="th-cyber hidden md:table-cell">
          <span class="inline-flex items-center gap-1">
            Quota
            <InfoTip label="Quota" text="Volume usage against the quota limit" />
          </span>
        </TableHead>
        <TableHead class="th-cyber">Status</TableHead>
      </TableRow>
    {/snippet}
    {#if volumeStore.loading}
      <TableSkeleton
        header={headerRow}
        caption="Loading volumes"
        cells={[
          { width: 'w-32' },
          { width: 'w-16' },
          { width: 'w-16', class: 'hidden sm:table-cell' },
          { width: 'w-20', class: 'hidden lg:table-cell' },
          { width: 'w-20', class: 'hidden lg:table-cell' },
          { width: 'w-24', class: 'hidden lg:table-cell' },
          { width: 'w-4' },
          { width: 'w-4' },
          { width: 'w-16', class: 'hidden md:table-cell' },
          { width: 'w-24', class: 'hidden md:table-cell' },
          { width: 'w-16', height: 'h-5' },
        ]}
      />
    {:else if volumeStore.error}
    <LoadError message={volumeStore.error} onRetry={() => refetch()} />
  {:else if volumeStore.volumes.length === 0}
      <EmptyState title="No volumes" description={hasFilter ? 'No volumes match the current filters.' : undefined} action={!hasFilter && canCreate ? { label: 'Create Volume', href: '/volumes/create' } : undefined} />
    {:else}
      <p class="sr-only" role="status" aria-live="polite">
        Showing {volumeStore.volumes.length} {volumeStore.volumes.length === 1 ? 'volume' : 'volumes'} on page {volumeStore.currentPage} of {volumeStore.totalPages}
      </p>
      <Table id="volumes-table" containerLabel="Volumes">
        <caption class="sr-only">Volumes</caption>
        <TableHeader>
          {@render headerRow()}
        </TableHeader>
        <TableBody>
          {#each volumeStore.volumes as volume (volume.id)}
            <TableRow
              class={`relative cursor-pointer hover:bg-muted/50 ${volume.isActive ? '' : 'bg-muted/40'}`}
            >
              <TableCell class="font-medium max-w-[12.5rem] truncate" title={volume.name}>
                <a href="/volumes/{volume.id}" class="after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring" aria-label="Volume {volume.name}{volume.isActive ? '' : ', deactivated'}">{volume.name}</a>
              </TableCell>
              <TableCell>
                <VolumeTypeBadge type={volume.volumeType} />
              </TableCell>
              <TableCell class="hidden sm:table-cell">
                {#if volume.storageType}<Badge variant="outline" class="capitalize">{volume.storageType}</Badge>{/if}
              </TableCell>
              <TableCell class="text-sm text-muted-foreground hidden lg:table-cell">{volume.region.name}</TableCell>
              <TableCell class="text-sm text-muted-foreground hidden lg:table-cell">{volume.metadataCluster?.name || '(not set)'}</TableCell>
              <TableCell class="text-sm text-muted-foreground hidden lg:table-cell">{volume.storage.name}</TableCell>
              <TableCell>
                {#if volume.locked}<Lock class="size-4 text-warning" role="img" aria-label="Locked" />{/if}
              </TableCell>
              <TableCell>
                {#if volume.encryption}<Shield class="size-4 text-primary" role="img" aria-label="Encrypted" />{/if}
              </TableCell>
              <TableCell class="text-sm text-muted-foreground hidden md:table-cell font-mono">{formatBytes(volume.liveVolume)}</TableCell>
              <TableCell class="text-sm text-muted-foreground hidden md:table-cell">{formatQuota(volume.totalVolume, volume.quotaLimit)}</TableCell>
              <TableCell><StatusBadge active={volume.isActive} locked={volume.locked} /></TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
      <Pagination currentPage={volumeStore.currentPage} totalPages={volumeStore.totalPages} onPageChange={(p) => refetch(p)} />
    {/if}
  {/if}
</div>
