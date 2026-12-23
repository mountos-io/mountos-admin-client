<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { useVolumes } from '#lib/core/stores/volumes.svelte.js';
  import { useStorages } from '#lib/core/stores/storages.svelte.js';
  import { useRegions } from '#lib/core/stores/regions.svelte.js';
  import { useClusters } from '#lib/core/stores/clusters.svelte.js';
  import { useAccounts } from '#lib/core/stores/accounts.svelte.js';
  import { useAuth } from '#lib/core/stores/auth.svelte.js';
  import { Button } from '#lib/components/ui/button/index.js';

  import {
    Card,
    CardContent,
    CardHeader,
    CardTitle,
    CardDescription,
    CardFooter
  } from '#lib/components/ui/card/index.js';

  import Input from '#lib/components/ui/input/input.svelte';
  import Label from '#lib/components/ui/label/label.svelte';
  import { Select } from '#lib/components/ui/select/index.js';
  import { Checkbox } from '#lib/components/ui/checkbox/index.js';
  import { Separator } from '#lib/components/ui/separator/index.js';
  import Combobox from '#lib/components/shared/Combobox.svelte';
  import EmptyState from '#lib/components/shared/EmptyState.svelte';
  import LoadError from '#lib/components/shared/LoadError.svelte';
  import FormSkeleton from '#lib/components/shared/FormSkeleton.svelte';
  import FieldLabel from '#lib/components/shared/FieldLabel.svelte';
  import InfoTip from '#lib/components/shared/InfoTip.svelte';
  import { showSuccessToast, showErrorToast, handleApiError } from '#lib/core/utils/toast.js';
  import { copyText } from '#lib/core/utils/clipboard.js';
  import { HUB_REGION_NAME } from '#lib/core/constants.js';
  import { gbToBytes, optionalNumber } from '#lib/core/utils/format.js';
  import { VOLUME_TYPE_OPTIONS, isVmDiskVolume } from '#lib/core/utils/volume-type.js';
  import { BLOCK_SIZES, VM_DISK_RECOMMENDED_BLOCK_SIZE } from '#lib/core/utils/options.js';
  import Copy from '@lucide/svelte/icons/copy';

  const volumeStore = useVolumes();
  const storageStore = useStorages();
  const regionStore = useRegions();
  const clusterStore = useClusters();
  const accountStore = useAccounts();
  const auth = useAuth();
  const accountId = $derived(accountStore.selectedAccountId);

  $effect(() => {
    if (!auth.loading && !auth.can('volumes', 'create')) {
      showErrorToast('Access denied')
      goto('/', { replaceState: true })
    }
  })

  let name = $state('');
  let description = $state('');
  let regionId = $state('');
  let storageId = $state('');
  let metadataClusterId = $state('');
  let volumeType = $state('general');
  let encryption = $state(false);
  let encryptionKey = $state('');
  let encryptionKeyRef = $state<HTMLInputElement | null>(null);
  let strictSnapshot = $state(true);
  let retentionPeriod = $state('30');
  let gracePeriod = $state('14');
  let forkGracePeriod = $state('1');
  let eventLogRetentionPeriod = $state('0');
  let quotaLimit = $state('');
  let submitting = $state(false);
  let createResult = $state<{ id: number; encryptionKey: string } | null>(null);
  const preselectedStorageId = page.url.searchParams.get('storageId') ?? '';
  const preselectedRegionId = page.url.searchParams.get('regionId') ?? '';
  let regionsLoaded = $state(false);

  $effect(() => {
    if (accountId) loadRegions(accountId)
  })

  function loadRegions(accountId: number) {
      regionId = ''
      regionsLoaded = false
      regionStore.fetchRegions(accountId, { page: 1, limit: 100 }).catch(() => { /* the store has the error */ }).finally(async () => {
        if (preselectedStorageId) {
          // Resolve the preselected storage's region so both fields land pre-filled.
          try {
            const storage = await storageStore.getStorage(Number(preselectedStorageId))
            regionId = String(storage.regionInfo.id)
          } catch {
            // Storage no longer resolves; fall back to manual region selection.
          }
        } else if (preselectedRegionId) {
          regionId = preselectedRegionId
        }
        regionsLoaded = true
      })
  }

  // Volumes attach to a storage within a region; the hub region has no attachable storages.
  const regionOptions = $derived(regionStore.regions.filter((r) => r.name !== HUB_REGION_NAME).map((r) => ({ value: String(r.id), label: r.name })));

  // Storage options are scoped to the selected region and refetched whenever it changes.
  let lastStorageRegion = ''
  $effect(() => {
    const rid = regionId
    if (rid === lastStorageRegion) return
    lastStorageRegion = rid
    storageId = ''
    if (!rid || !accountId) return
    loadStorages(accountId, Number(rid))
  })

  function loadStorages(accountId: number, regionId: number) {
    storageStore.fetchStorages({ accountId, page: 1, limit: 100, filters: { regionId } }).catch(() => { /* the store has the error */ }).finally(() => {
      // Only honor the preselection when that storage is active and attachable.
      if (preselectedStorageId && storageStore.storages.some((s) => String(s.id) === preselectedStorageId && s.isActive)) {
        storageId = preselectedStorageId;
      }
    })
  }

  // A volume can only attach to an active storage (the API rejects inactive ones).
  const storageOptions = $derived(
    storageStore.storages
      .filter((s) => s.isActive)
      .map((s) => ({ value: String(s.id), label: s.name })),
  );
  $effect(() => {
    if (storageId && !storageOptions.some((o) => o.value === storageId)) storageId = '';
  });

  const storagesLoading = $derived(!!regionId && storageStore.loading);

  // Volumes are placed on a region cluster; load the selected region's clusters so the
  // operator can pick the availability/placement boundary explicitly.
  let lastClusterRegion = ''
  $effect(() => {
    const rid = regionId;

    if (rid === lastClusterRegion) return;

    lastClusterRegion = rid;
    metadataClusterId = '';

    if (rid) loadClusters(Number(rid));
  });

  function loadClusters(regionId: number) {
    clusterStore.fetchClusters(regionId, { isActive: true }).catch(() => { /* the store has the error */ })
  }

  // Only ready+active clusters can host a volume; each is an availability/placement boundary.
  const clusterOptions = $derived(clusterStore.clustersFor(Number(regionId)).filter((c) => c.isActive && c.isReady).map((c) => ({
    value: String(c.id),
    label: c.defaultCluster ? `${c.name} (default)` : c.name
  })));

  const clustersLoading = $derived(!!regionId && clusterStore.isLoading(Number(regionId)));

  // Preselect the region's default cluster so the prior default-only behaviour is preserved.
  $effect(() => {
    if (metadataClusterId || !clusterOptions.length) return;

    const def = clusterStore.clustersFor(Number(regionId)).find((c) => c.defaultCluster && c.isActive && c.isReady);

    metadataClusterId = String(def?.id ?? clusterOptions[0].value);
  });

  $effect(() => {
    if (encryption && encryptionKeyRef) encryptionKeyRef.focus()
  })

  // A hint only. A VM disk volume works on any storage block size.
  const vmDiskBlockSizeHint = $derived.by(() => {
    if (!isVmDiskVolume(volumeType)) return ''
    const size = storageStore.storages.find((s) => String(s.id) === storageId)?.blockSize
    if (!size || size >= VM_DISK_RECOMMENDED_BLOCK_SIZE) return ''
    const label = BLOCK_SIZES.find((b) => Number(b.value) === size)?.label ?? `${size} bytes`
    return `This storage has a small block size (${label}). VM disks write many small objects on it, so 1 MiB or more is recommended.`
  })
  const canSubmit = $derived(name.trim() && storageId && volumeType)

  async function handleSubmit(e: Event) {
    e.preventDefault()
    if (!canSubmit || !accountId) return
    submitting = true
    try {
      const result = await volumeStore.createVolume({
        accountId,
        storageId: Number(storageId),
        metadataClusterId: metadataClusterId ? Number(metadataClusterId) : undefined,
        name: name.trim(),
        description: description.trim() || undefined,
        volumeType,
        encryption: encryption ? true : undefined,
        encryptionKey: encryption && encryptionKey.trim() ? encryptionKey.trim() : undefined,
        // A VM disk volume has no file metadata, so it takes the server default.
        strictSnapshot: isVmDiskVolume(volumeType) ? undefined : strictSnapshot,
        retention: {
          dataDays: optionalNumber(retentionPeriod),
          forkGraceDays: optionalNumber(forkGracePeriod),
          eventLogDays: optionalNumber(eventLogRetentionPeriod),
          graceDays: auth.isUserRole ? undefined : optionalNumber(gracePeriod),
        },
        quotaLimit: !auth.isUserRole && quotaLimit ? gbToBytes(Number(quotaLimit)) : undefined,
      })
      showSuccessToast('Volume created')
      if (result.encryptionKey) {
        createResult = { id: result.id, encryptionKey: result.encryptionKey }
      } else {
        goto(`/volumes/${result.id}`, { replaceState: true })
      }
    } catch (err: unknown) {
      handleApiError(err, 'Failed to create volume')
    } finally {
      submitting = false
    }
  }

  async function copyKey() {
    if (!createResult?.encryptionKey) return
    if (await copyText(createResult.encryptionKey)) {
      showSuccessToast('Copied to clipboard')
    } else {
      showErrorToast('Failed to copy')
    }
  }
</script>

<svelte:head><title>Create Volume · mountOS Admin</title></svelte:head>

<div class="mx-auto max-w-2xl space-y-6">
  <h1 class="sr-only">{createResult ? 'Volume Created' : 'Create Volume'}</h1>
  {#if !accountId}
    <EmptyState title="Select an account" description="Choose an account before creating a volume." />
  {:else if !regionsLoaded}
    <FormSkeleton fields={7} />
  {:else if createResult}
    <Card cornerBrackets role="status" aria-live="polite">
      <CardHeader>
        <CardTitle>Volume Created</CardTitle>
      </CardHeader>
      <CardContent>
        {#if createResult.encryptionKey}
          <p class="text-sm text-muted-foreground mb-3">Save the encryption key below; it will not be shown again.</p>
          <dl class="rounded-sm border p-3 space-y-2 bg-muted/50">
            <dt class="text-sm text-muted-foreground">Encryption Key</dt>
            <dd class="font-mono text-sm break-all">{createResult.encryptionKey}</dd>
          </dl>
          <Button variant="outline" size="sm" class="mt-3 gap-1.5" onclick={copyKey}>
            <Copy class="h-4 w-4" /> Copy Key
          </Button>
        {/if}
      </CardContent>
      <CardFooter>
        <Button onclick={() => goto(`/volumes/${createResult?.id}`)}>View Volume</Button>
      </CardFooter>
    </Card>
  {:else}
    <Card cornerBrackets>
      <CardHeader>
        <CardTitle>Create Volume</CardTitle>
        <CardDescription>Create a volume on an existing storage backend.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onsubmit={handleSubmit} class="space-y-4">
          <div class="space-y-2">
            <Label for="name">Name</Label>
            <Input id="name" bind:value={name} placeholder="Volume name" required aria-required="true" autocomplete="off" />
          </div>
          <div class="space-y-2">
            <Label for="description">Description</Label>
            <Input id="description" bind:value={description} placeholder="Description" autocomplete="off" />
          </div>
          <div class="space-y-2">
            <Label id="region-label">Region</Label>
            {#if regionStore.error}
              <LoadError compact message="The regions did not load. {regionStore.error}" onRetry={() => accountId && loadRegions(accountId)} />
            {:else}
              <Combobox options={regionOptions} bind:value={regionId} placeholder="Select region..." emptyText="No regions found." aria-labelledby="region-label" />
            {/if}
          </div>
          <div class="space-y-2">
            <Label id="storage-label">Storage</Label>
            {#if !regionId}
              <p class="text-sm text-muted-foreground">Select a region first.</p>
            {:else if storagesLoading}
              <p class="text-sm text-muted-foreground">Loading storages…</p>
            {:else if storageStore.error}
              <LoadError compact message="The storages did not load. {storageStore.error}" onRetry={() => accountId && loadStorages(accountId, Number(regionId))} />
            {:else}
              <Combobox options={storageOptions} bind:value={storageId} placeholder="Select storage..." emptyText="No storages found." aria-labelledby="storage-label" />
              <p class="text-xs text-warning" role="status">{vmDiskBlockSizeHint}</p>
            {/if}
          </div>
          <div class="space-y-2">
            <FieldLabel id="cluster-label" tooltip="The availability/placement cluster that hosts this volume's metadata. Defaults to the region's default cluster.">
              Availability / placement
            </FieldLabel>
            {#if !regionId}
              <p class="text-sm text-muted-foreground">Select a region first.</p>
            {:else if clustersLoading}
              <p class="text-sm text-muted-foreground">Loading clusters…</p>
            {:else if clusterStore.errorFor(Number(regionId))}
              <LoadError compact message="The clusters did not load. Without a selection the default placement is used. {clusterStore.errorFor(Number(regionId))}" onRetry={() => loadClusters(Number(regionId))} />
            {:else if clusterOptions.length === 0}
              <p class="text-sm text-muted-foreground">No ready clusters in this region; the default placement is used.</p>
            {:else}
              <Select id="cluster" ariaLabelledby="cluster-label" bind:value={metadataClusterId}
                placeholder="Select cluster..." options={clusterOptions} />
            {/if}
          </div>
          <div class="space-y-2">
            <FieldLabel for="volumeType" tooltip={"**General:** POSIX filesystem volume.\n**Iceberg:** lake catalog for query engines.\n**Lance:** Lance datasets for vector and ML workloads.\n**VM disk:** disks for sandboxes, served by the vm_disk agent. Not mounted."}>
              Volume Kind
            </FieldLabel>
            <Select id="volumeType" bind:value={volumeType} placeholder="Select kind..."
              options={VOLUME_TYPE_OPTIONS} />
          </div>

          <Separator />

          <fieldset class="space-y-2">
            <legend class="text-sm font-medium">Encryption</legend>
            <Checkbox bind:checked={encryption} label="Enable encryption" />
            {#if encryption}
              <div class="space-y-2">
                <Label for="encryptionKey">Encryption Key</Label>
                <Input id="encryptionKey" bind:value={encryptionKey} bind:ref={encryptionKeyRef} placeholder="Leave empty to auto-generate" />
              </div>
            {/if}
          </fieldset>

          {#if !isVmDiskVolume(volumeType)}
            <Separator />

            <fieldset class="space-y-2">
              <legend class="text-sm font-medium">Snapshots</legend>
              <div class="inline-flex items-center gap-1">
                <Checkbox id="strictSnapshot" bind:checked={strictSnapshot} label="Strict snapshot" />
                <InfoTip label="Strict snapshot" text={"**On:** fork snapshots keep the exact file metadata (mode, owner, ctime, hard link count) of their snapshot time.\n\n**Off:** later changes to this metadata can show in older fork snapshots.\n\nFile names and file content stay exact in both modes.\n\nIn both modes, older fork snapshots can show later times and link counts of a folder, because these change when its entries change."} />
              </div>
            </fieldset>
          {/if}

          <Separator />

          <fieldset class="space-y-2">
            <legend class="text-sm font-medium">Retention & Lifecycle</legend>
            <div class="flex flex-wrap gap-x-8 gap-y-4">
              <div class="space-y-2">
                <FieldLabel for="retentionPeriod" tooltip={"Number of days back snapshot traversal can reach.\n\nBeyond this window, snapshot mounts may show inconsistent data due to cleaned-up data. An active fork pinning older data may force retention beyond the configured window."}>
                  Day Retention Window (days)
                </FieldLabel>
                <Input id="retentionPeriod" type="number" class="w-[7.5rem]" bind:value={retentionPeriod} placeholder="30" min="1" max="366" aria-describedby="retentionPeriod-hint" />
                <p id="retentionPeriod-hint" class="sr-only">Number of days back snapshot traversal can reach</p>
              </div>
              {#if !auth.isUserRole}
                <div class="space-y-2">
                  <FieldLabel for="gracePeriod" tooltip="After deactivation, the cleanup options chosen then run when this period ends. A volume that keeps all its data can be reactivated at any time.">
                    Grace Period (days)
                  </FieldLabel>
                  <Input id="gracePeriod" type="number" class="w-[7.5rem]" bind:value={gracePeriod} placeholder="14" min="0" max="91" aria-describedby="gracePeriod-hint" />
                  <p id="gracePeriod-hint" class="sr-only">Time between the deactivation and the start of the cleanup</p>
                </div>
              {/if}
              <div class="space-y-2">
                <FieldLabel for="forkGracePeriod" tooltip="After a named fork is deactivated, the window to restore it before its data is permanently cleaned up.">
                  Fork Grace Period (days)
                </FieldLabel>
                <Input id="forkGracePeriod" type="number" class="w-[7.5rem]" bind:value={forkGracePeriod} placeholder="1" min="1" max="30" aria-describedby="forkGracePeriod-hint" />
                <p id="forkGracePeriod-hint" class="sr-only">After a named fork is deactivated, the window to restore it before its data is permanently cleaned up</p>
              </div>
              <div class="space-y-2">
                <FieldLabel for="eventLogRetentionPeriod" tooltip="How many days of file/folder change events are kept for this volume. 0 disables change-event logging (saves resources).">
                  Event Log Retention (days)
                </FieldLabel>
                <Input id="eventLogRetentionPeriod" type="number" class="w-[7.5rem]" bind:value={eventLogRetentionPeriod} placeholder="0" min="0" max="30" aria-describedby="eventLogRetentionPeriod-hint" />
                <p id="eventLogRetentionPeriod-hint" class="sr-only">How many days of file/folder change events are kept for this volume. 0 disables change-event logging</p>
              </div>
            </div>
          </fieldset>

          {#if !auth.isUserRole}
            <Separator />

            <div class="space-y-2">
              <Label for="quotaLimit">Quota Limit (GB)</Label>
              <Input id="quotaLimit" type="number" class="w-[7.5rem]" bind:value={quotaLimit} placeholder="0" min="0" step="0.01" aria-describedby="quotaLimit-hint" />
              <p id="quotaLimit-hint" class="text-xs text-muted-foreground">0 means unlimited.</p>
            </div>
          {/if}

          <div class="flex flex-wrap gap-3 pt-2">
            <Button variant="primary" type="submit" class="cyberpunk-skewed-sm" disabled={submitting || !canSubmit}>
              {submitting ? 'Creating...' : 'Create Volume'}
            </Button>
            <Button variant="outline" type="button" onclick={() => goto('/volumes')}>
              Cancel
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  {/if}
</div>
