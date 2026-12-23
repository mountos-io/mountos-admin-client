<script lang="ts">
  import { onDestroy } from 'svelte'
  import { goto } from '$app/navigation'
  import { useRegions } from '#lib/core/stores/regions.svelte.js'
  import { useNodes } from '#lib/core/stores/nodes.svelte.js'
  import { useClusters } from '#lib/core/stores/clusters.svelte.js'
  import { useAccounts } from '#lib/core/stores/accounts.svelte.js'
  import { HUB_REGION_NAME, HUB_SERVICE_TYPE } from '#lib/core/constants.js'
  import { useAuth } from '#lib/core/stores/auth.svelte.js'
  import { usePreferences } from '#lib/stores/preferences.svelte.js'
  import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '#lib/components/ui/table/index.js'
  import { Badge } from '#lib/components/ui/badge/index.js'
  import UpdateIndicator from '#lib/components/shared/UpdateIndicator.svelte'
  import { useReleases } from '#lib/core/stores/releases.svelte.js'
  import { Button } from '#lib/components/ui/button/index.js'
  import FilterSelect from '#lib/components/shared/FilterSelect.svelte'
  import Pagination from '#lib/components/shared/Pagination.svelte'
  import EmptyState from '#lib/components/shared/EmptyState.svelte'
  import LoadError from '#lib/components/shared/LoadError.svelte'
  import TableSkeleton from '#lib/components/shared/TableSkeleton.svelte'
  import { showErrorToast } from '#lib/core/utils/toast.js'
  import { formatRelative, nodeStatusVariant, formatBinaryVersion } from '#lib/core/utils/format.js'
  import { poolUtilColor } from '#lib/core/utils/metrics.js'
  import { errorText } from '#lib/core/utils/message.js'
  import { POLL_OPTIONS } from '#lib/core/utils/options.js'
  import { createActivePoll, type ActivePoll } from '#lib/core/utils/activePoll.js'
  import FilterPanel from '#lib/components/shared/FilterPanel.svelte'
  import Network from '@lucide/svelte/icons/network'

  const SERVICE_COLORS: Record<string, string> = {
    hub:       '--pastel-region',
    dataserv:  '--pastel-user',
    gcserv:    '--pastel-role',
    blockserv: '--pastel-storage',
    mfuse:     '--pastel-mount',
  }

  function loadColor(v: number): string {
    if (v > 125) return 'var(--destructive)'
    if (v > 100) return 'var(--warning)'
    return 'var(--success)'
  }

  const regionStore = useRegions()
  const nodeStore = useNodes()
  const releases = useReleases()
  const clusterStore = useClusters()
  const accountStore = useAccounts()
  const auth = useAuth()
  const prefs = usePreferences()

  let selectedRegionId = $state('')
  let currentPage = $state(1)
  let initialized = $state(false)

  const regionOptions = $derived([
    { value: '', label: 'All Regions' },
    ...regionStore.regions.map(r => ({ value: String(r.id), label: r.name })),
  ])

  const regionNameMap = $derived(
    new Map(regionStore.regions.map(r => [r.id, r.name]))
  )

  // Hub nodes are cross-account; the hub (system-account) region is absent from
  // the account-scoped region list, so resolve a hub-type node's region by name
  // rather than showing its raw id.
  function regionLabel(node: { regionId: number; serviceType: string }): string {
    const name = regionNameMap.get(node.regionId)
    if (name) return name
    if (node.serviceType === HUB_SERVICE_TYPE) return HUB_REGION_NAME
    return String(node.regionId)
  }

  // Cluster names are region-scoped (cluster id 2 in region A is not
  // cluster id 2 in region B), so the lookup key has to include both.
  // Pre-fetched for every non-hub region so the column resolves names in
  // both scoped and cross-region views.
  const clusterNameMap = $derived.by(() => {
    const m = new Map<string, string>()
    for (const r of regionStore.regions) {
      if (r.name === HUB_REGION_NAME) continue
      for (const c of clusterStore.clustersFor(r.id)) {
        m.set(`${r.id}:${c.id}`, c.name)
      }
    }
    return m
  })

  function isHubRegion(regionId: number): boolean {
    return regionNameMap.get(regionId) === HUB_REGION_NAME
  }

  const SERVICE_TYPE_OPTIONS = [
    { value: '', label: 'All Types' },
    { value: 'hub', label: 'appserv' },
    { value: 'dataserv', label: 'dataserv' },
    { value: 'gcserv', label: 'gcserv' },
    { value: 'blockserv', label: 'blockserv' },
    { value: 'mfuse', label: 'mfuse' },
  ] as const

  const STATUS_OPTIONS = [
    { value: '', label: 'All Statuses' },
    { value: 'healthy', label: 'Healthy' },
    { value: 'registered', label: 'Registered' },
    { value: 'unhealthy', label: 'Unhealthy' },
    { value: 'draining', label: 'Draining' },
  ] as const

  const ACTIVITY_OPTIONS = [
    { value: '', label: 'All Activity' },
    { value: '6', label: 'Inactive ≤ 6h' },
    { value: '12', label: 'Inactive ≤ 12h' },
    { value: '24', label: 'Inactive ≤ 1d' },
    { value: '72', label: 'Inactive ≤ 3d' },
    { value: '168', label: 'Inactive ≤ 7d' },
    { value: '360', label: 'Inactive ≤ 15d' },
  ] as const

  let pollValue = $state('')
  let poll: ActivePoll | null = null

  function setPoll(v: string) {
    pollValue = v
    poll?.stop()
    poll = null
    const secs = Number(v)
    if (secs > 0) {
      poll = createActivePoll(() => nodeStore.refetch(), secs * 1000)
      poll.start()
    }
  }

  onDestroy(() => poll?.stop())

  const activityValue = $derived(nodeStore.inactiveHours != null ? String(nodeStore.inactiveHours) : '')

  const totalPages = $derived(Math.max(1, Math.ceil(nodeStore.nodes.length / prefs.pageSize)))
  const pagedNodes = $derived(nodeStore.nodes.slice((currentPage - 1) * prefs.pageSize, currentPage * prefs.pageSize))

  $effect(() => {
    if (!auth.loading && !auth.can('serviceNodes', 'read')) {
      showErrorToast('Access denied')
      goto('/', { replaceState: true })
      return
    }
    if (accountStore.selectedAccountId != null) regionStore.fetchRegions(accountStore.selectedAccountId).catch(() => { /* the store has the error */ })
  })

  // Resolve cluster names for the Cluster column in a single account-scoped call
  // rather than fanning out one request per region. Refetches when the operator
  // switches accounts.
  let clusterError = $state('')

  $effect(() => {
    void loadClusterNames(accountStore.selectedAccountId)
  })

  async function loadClusterNames(accountId: number | null) {
    clusterError = ''
    if (accountId == null) return
    try {
      await clusterStore.fetchAllClusters(accountId)
    } catch (e: unknown) {
      if (accountId === accountStore.selectedAccountId) clusterError = errorText(e, 'Request failed')
    }
  }

  // Release metadata for the update indicators. Fetched once; the server caches it and
  // an unreachable bucket degrades to "no indicator" rather than a page error.
  $effect(() => {
    if (!releases.loaded && !releases.loading) {
      releases.fetchReleases().catch(() => { /* indicator is additive, never fatal */ })
    }
  })

  // Load the cross-region node view, scoped to the selected account, and refetch
  // when the operator switches accounts. A specific region selection is owned by
  // onRegionChange instead.
  $effect(() => {
    const accountId = accountStore.selectedAccountId
    if (!regionStore.regions.length || accountId == null) return
    if (!initialized) { initialized = true; nodeStore.clearFilters() }
    if (!selectedRegionId) nodeStore.fetchAllNodes(accountId).catch(() => { /* non-fatal */ })
  })

  // The nodes of all regions load after the regions, so a failure of the regions leaves no nodes.
  const loadError = $derived((!selectedRegionId && regionStore.error) || nodeStore.error)

  function retry() {
    const accountId = accountStore.selectedAccountId
    if (selectedRegionId) nodeStore.fetchNodes(Number(selectedRegionId)).catch(() => { /* the store has the error */ })
    else if (accountId == null) return
    else if (regionStore.error) regionStore.fetchRegions(accountId).catch(() => { /* the store has the error */ })
    else nodeStore.fetchAllNodes(accountId).catch(() => { /* the store has the error */ })
  }

  function onRegionChange(v: string) {
    if (poll) { poll.stop(); poll = null; pollValue = '' }
    selectedRegionId = v
    currentPage = 1
    nodeStore.clearFilters()
    // Region selected → fetch that region; clearing it falls back to the
    // account-scoped all-nodes effect above.
    if (v) nodeStore.fetchNodes(Number(v)).catch(() => { /* the store has the error */ })
  }

  function onTypeChange(v: string) {
    if (poll) { poll.stop(); poll = null; pollValue = '' }
    currentPage = 1
    nodeStore.setServiceType(v)
  }

  function onStatusChange(v: string) {
    if (poll) { poll.stop(); poll = null; pollValue = '' }
    currentPage = 1
    nodeStore.setStatus(v)
  }
</script>

<svelte:head><title>Nodes · mountOS Admin</title></svelte:head>

<div class="space-y-4">
  <h1 class="min-w-0 text-2xl font-bold tracking-tight wrap-anywhere">Nodes</h1>

  <FilterPanel class="max-w-full text-base">
    <FilterSelect class="text-base"
      options={regionOptions}
      value={selectedRegionId}
      placeholder="All Regions"
      onchange={onRegionChange}
    />
    <FilterSelect class="text-base"
      options={SERVICE_TYPE_OPTIONS}
      value={nodeStore.serviceType}
      placeholder="All Types"
      onchange={onTypeChange}
    />
    <FilterSelect class="text-base"
      options={STATUS_OPTIONS}
      value={nodeStore.status}
      placeholder="All Statuses"
      onchange={onStatusChange}
    />
    <FilterSelect class="text-base"
      options={ACTIVITY_OPTIONS}
      value={activityValue}
      placeholder="All Activity"
      onchange={(v) => { currentPage = 1; nodeStore.setInactiveHours(v ? Number(v) : undefined) }}
    />
    <FilterSelect class="text-base"
      options={POLL_OPTIONS}
      value={pollValue}
      placeholder="Poll Off"
      onchange={setPoll}
    />
    {#if selectedRegionId}
      <Button variant="outline" size="sm" class="gap-1.5 font-normal text-muted-foreground text-base" href="/nodes/{selectedRegionId}">
        <Network class="h-4 w-4" />
        View Topology
      </Button>
    {/if}
  </FilterPanel>

  {#snippet headerRow()}
    <TableRow>
      <TableHead class="th-cyber">Node ID</TableHead>
      {#if !selectedRegionId}
        <TableHead class="th-cyber">Region</TableHead>
      {/if}
      <TableHead class="th-cyber hidden lg:table-cell">Cluster</TableHead>
      <TableHead class="th-cyber">Type</TableHead>
      <TableHead class="th-cyber hidden md:table-cell">Address</TableHead>
      <TableHead class="th-cyber hidden xl:table-cell">Metrics</TableHead>
      <TableHead class="th-cyber hidden xl:table-cell">Instance</TableHead>
      <TableHead class="th-cyber">Status</TableHead>
      <TableHead class="th-cyber hidden md:table-cell">Memory</TableHead>
      <TableHead class="th-cyber hidden md:table-cell">Load</TableHead>
      <TableHead class="th-cyber hidden lg:table-cell">Last Heartbeat</TableHead>
    </TableRow>
  {/snippet}

  {#if clusterError && nodeStore.nodes.length > 0}
    <LoadError compact message="The cluster names did not load, so the table shows the cluster numbers. {clusterError}" onRetry={() => loadClusterNames(accountStore.selectedAccountId)} />
  {/if}

  {#if (regionStore.loading || nodeStore.loading) && nodeStore.nodes.length === 0}
    <TableSkeleton
      header={headerRow}
      caption="Loading nodes"
      cells={selectedRegionId
        ? [
            { width: 'w-32' },
            { width: 'w-20', class: 'hidden lg:table-cell' },
            { width: 'w-20', height: 'h-5' },
            { width: 'w-32', class: 'hidden md:table-cell' },
            { width: 'w-32', class: 'hidden xl:table-cell' },
            { width: 'w-24', class: 'hidden xl:table-cell' },
            { width: 'w-16', height: 'h-5' },
            { width: 'w-12', class: 'hidden md:table-cell' },
            { width: 'w-12', class: 'hidden md:table-cell' },
            { width: 'w-20', class: 'hidden lg:table-cell' },
          ]
        : [
            { width: 'w-32' },
            { width: 'w-20' },
            { width: 'w-20', class: 'hidden lg:table-cell' },
            { width: 'w-20', height: 'h-5' },
            { width: 'w-32', class: 'hidden md:table-cell' },
            { width: 'w-32', class: 'hidden xl:table-cell' },
            { width: 'w-24', class: 'hidden xl:table-cell' },
            { width: 'w-16', height: 'h-5' },
            { width: 'w-12', class: 'hidden md:table-cell' },
            { width: 'w-12', class: 'hidden md:table-cell' },
            { width: 'w-20', class: 'hidden lg:table-cell' },
          ]}
    />
  {:else if loadError && nodeStore.nodes.length === 0}
    <LoadError message={loadError} onRetry={retry} />
  {:else if nodeStore.nodes.length === 0}
    <EmptyState title="No nodes" description="No nodes found matching the current filters." />
  {:else}
    <Table containerLabel="Nodes">
      <caption class="sr-only">Service nodes</caption>
      <TableHeader>
        {@render headerRow()}
      </TableHeader>
      <TableBody>
        {#each pagedNodes as node (`${node.regionId}-${node.nodeId}`)}
          <TableRow class="relative cursor-pointer hover:bg-muted/50">
            <TableCell class="font-mono text-sm">
              <a href="/nodes/{node.regionId}/{node.nodeId}" class="after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring" aria-label="Node {node.nodeId}">{node.nodeId}</a>
              {#if node.binaryVersion != null}
                {@const running = formatBinaryVersion(node.binaryVersion)}
                <Badge variant="outline" class="relative z-10 ml-1.5 font-mono text-xs">{running}</Badge>
                <UpdateIndicator class="ml-1 align-middle" {running} status={releases.updateStatusFor(node.serviceType, running)} />
              {/if}
            </TableCell>
            {#if !selectedRegionId}
              <TableCell>
                <a
                  href="/nodes/{node.regionId}"
                  class="relative z-10 text-sm hover:underline rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {regionLabel(node)}
                </a>
              </TableCell>
            {/if}
            <TableCell class="hidden lg:table-cell">
              {#if isHubRegion(node.regionId)}
                <span class="text-muted-foreground text-sm font-mono">{HUB_REGION_NAME}</span>
              {:else if node.metadataClusterId}
                <a
                  href="/regions/{node.regionId}?cluster={node.metadataClusterId}"
                  class="relative z-10 inline-block min-w-6 text-sm font-mono hover:underline rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {clusterNameMap.get(`${node.regionId}:${node.metadataClusterId}`) ?? `#${node.metadataClusterId}`}
                </a>
              {:else}
                <span class="text-muted-foreground text-sm">N/A</span>
              {/if}
            </TableCell>
            <TableCell>
              <Badge variant="outline" class="font-mono text-xs" style={SERVICE_COLORS[node.serviceType] && `color: var(${SERVICE_COLORS[node.serviceType]}-text); border-color: var(${SERVICE_COLORS[node.serviceType]})`}>{node.serviceType}</Badge>
            </TableCell>
            <TableCell class="font-mono text-sm text-muted-foreground hidden md:table-cell">{node.advertiseAddr}</TableCell>
            <TableCell class="font-mono text-sm text-muted-foreground hidden xl:table-cell max-w-40">
              {#if node.metricsEndpoint}
                <span class="block truncate" title={node.metricsEndpoint}>{node.metricsEndpoint}</span>
              {:else}
                <span>·</span>
              {/if}
            </TableCell>
            <TableCell class="font-mono text-sm text-muted-foreground hidden xl:table-cell max-w-40">
              {#if node.instanceId}
                <span class="block truncate" title={node.instanceId}>{node.instanceId}</span>
              {:else}
                <span>·</span>
              {/if}
            </TableCell>
            <TableCell><Badge variant={nodeStatusVariant(node.status)}>{node.status}</Badge></TableCell>
            <TableCell class="font-mono text-sm hidden md:table-cell">
              {#if node.memUsage != null}
                <span style="color: {poolUtilColor(Math.round(node.memUsage * 100))}">{Math.round(node.memUsage * 100)}%</span>
              {:else}
                <span class="text-muted-foreground">·</span>
              {/if}
            </TableCell>
            <TableCell class="font-mono text-sm hidden md:table-cell">
              {#if node.sysLoad != null}
                <span style="color: {loadColor(node.sysLoad)}">{node.sysLoad}%</span>
              {:else}
                <span class="text-muted-foreground">·</span>
              {/if}
            </TableCell>
            <TableCell class="text-sm text-muted-foreground hidden lg:table-cell">
              {node.lastHeartbeat ? formatRelative(node.lastHeartbeat) : '·'}
            </TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
    <Pagination {currentPage} {totalPages} onPageChange={(p) => currentPage = p} />
  {/if}
</div>
