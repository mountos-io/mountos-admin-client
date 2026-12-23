<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { useStorages } from '#lib/core/stores/storages.svelte.js';
  import { useAuth } from '#lib/core/stores/auth.svelte.js';
  import { Card, CardHeader, CardTitle, CardContent, CardFooter } from '#lib/components/ui/card/index.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Badge } from '#lib/components/ui/badge/index.js';
  import { Separator } from '#lib/components/ui/separator/index.js';
  import Input from '#lib/components/ui/input/input.svelte';
  import SecretInput from '#lib/components/ui/input/secret-input.svelte';
  import Label from '#lib/components/ui/label/label.svelte';
  import StatusBadge from '#lib/components/shared/StatusBadge.svelte';
  import BucketTester from '#lib/components/shared/BucketTester.svelte';
  import BlockCopysets from '#lib/components/shared/BlockCopysets.svelte';
  import StorageVolumes from '#lib/components/shared/StorageVolumes.svelte';
  import CompatibleStorages from '#lib/components/shared/CompatibleStorages.svelte';
  import ConfirmDialog from '#lib/components/shared/ConfirmDialog.svelte';
  import DetailError from '#lib/components/shared/DetailError.svelte';
  import DetailSkeleton from '#lib/components/shared/DetailSkeleton.svelte';
  import { badAddress } from '#lib/core/api/errors.js';
  import { showErrorToast, showSuccessToast, handleApiError } from '#lib/core/utils/toast.js';
  import { errorText } from '#lib/core/utils/message.js';
  import { editFocus } from '#lib/core/utils/focus.js';
  import { copyText } from '#lib/core/utils/clipboard.js';
  import { formatBytes } from '#lib/core/utils/format.js';
  import { useConfirmDialog } from '#lib/stores/confirm-dialog.svelte.js';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import CopyIcon from '@lucide/svelte/icons/copy';
  import CheckIcon from '@lucide/svelte/icons/check';
  import PencilIcon from '@lucide/svelte/icons/pencil';
  import FlaskConical from '@lucide/svelte/icons/flask-conical';
  import Loader2 from '@lucide/svelte/icons/loader-2';
  import DatabaseIcon from '@lucide/svelte/icons/database';
  import ServerIcon from '@lucide/svelte/icons/server';
  import Wrench from '@lucide/svelte/icons/wrench';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import type { Storage, EditStorageRequest } from '#lib/core/api/types.js';
  import { Select } from '#lib/components/ui/select/index.js';
  import { Checkbox } from '#lib/components/ui/checkbox/index.js';
  import { BLOCK_SIZES, DEDUP_HELP } from '#lib/core/utils/options.js';
  import { api } from '#lib/core/stores/client.svelte.js';
  import { tuningInput, tuningOf, tuningSummary, type TuningValues } from '#lib/core/utils/vmdisk-tuning.js';
  import TuningFields from '#lib/components/vmdisk/tuning-fields.svelte';
  import { getProvider } from '#lib/core/utils/object-storage-providers.js';

  const LAYOUT_LOCK_HINT = 'Set while the storage has no volume. To change it, create a new storage and attach new volumes to it. The new storage can use the same bucket or container.'

  const store = useStorages();
  const auth = useAuth();
  const id = $derived(Number(page.params.id));

  $effect(() => {
    if (!auth.loading && !auth.can('storages', 'read')) {
      showErrorToast('Access denied')
      goto('/', { replaceState: true })
    }
  })

  let storage = $state<Storage | null>(null);
  let loading = $state(true);
  let loadError = $state.raw<unknown>(null);
  let attempt = $state(0); // Retry adds one, which loads the page again
  let volumesRefreshKey = $state(0);
  const dialog = useConfirmDialog(() => reload());
  let editing = $state(false);
  let editName = $state('');
  let editEndpoint = $state('');
  let editBlockSize = $state('');
  let editDedup = $state(false);
  let editTuning = $state<TuningValues>({ ioTimeoutS: null, probeWidth: null, readAheadBlocks: null, readAheadMib: null });
  // Block size, dedup and endpoint change only while the storage has no volume of any state.
  // They stay locked until the check says there is none. Bucket, bucket region and base path are
  // shown read-only because the edit request cannot carry them.
  type VolumeCheck = 'checking' | 'has-volumes' | 'none' | 'failed'
  let volumeCheck = $state<VolumeCheck>('checking');
  const locationLocked = $derived(volumeCheck !== 'none');
  const locationHelp = $derived.by(() => {
    switch (volumeCheck) {
      case 'checking': return 'Checking whether this storage has volumes…'
      case 'has-volumes': return LAYOUT_LOCK_HINT
      case 'failed': return 'Locked: the volume check failed.'
      default: return 'These can change only while this storage has no volumes. The server refuses a change after the first volume exists.'
    }
  });
  // Each edit session gets a number. A volume check result from an older session is dropped.
  let editSession = 0;
  let editAccessKey = $state('');
  let editSecretKey = $state('');
  const editAccessKeyLabel = $derived(getProvider(storage?.providerType ?? '')?.accessKeyLabel ?? 'Access Key');
  const editSecretKeyLabel = $derived(getProvider(storage?.providerType ?? '')?.secretKeyLabel ?? 'Secret Key');
  const editBucketLabel = $derived(getProvider(storage?.providerType ?? '')?.bucketLabel ?? 'Bucket');
  const editRegionLabel = $derived(getProvider(storage?.providerType ?? '')?.regionLabel ?? 'Region');

  // Disambiguate the provider's bucket region from the mountOS region field shown alongside it.
  const providerRegionLabel = $derived(editRegionLabel === 'Region' ? 'Bucket Region' : editRegionLabel);

  let editSubmitting = $state(false);
  let credTestPassed = $state(false);
  let bucketTesting = $state(false);

  async function runBucketTest() {
    if (!storage || bucketTesting) return
    bucketTesting = true
    try {
      await store.testStorageBucket(storage.id)
      showSuccessToast('Bucket test passed')
    } catch (e: unknown) {
      showErrorToast(errorText(e, 'Bucket test failed'))
    } finally {
      bucketTesting = false
    }
  }

  const credsChanged = $derived(!!(editAccessKey.trim() || editSecretKey.trim()));
  const credsBothFilled = $derived(!credsChanged || !!editAccessKey.trim() && !!editSecretKey.trim());
  const canSave = $derived(editName.trim() && !editSubmitting && credsBothFilled && (!credsChanged || credTestPassed));
  let fetchCtrl: AbortController | undefined;

  $effect(() => {
    void attempt;
    if (Number.isNaN(id)) {
      storage = null;
      loadError = badAddress();
      loading = false;

      return;
    }

    fetchCtrl?.abort();
    fetchCtrl = new AbortController();

    const ctrl = fetchCtrl;

    loading = true;
    // The form holds the values of the storage that was open. Close it when the route changes.
    editing = false;
    editSession++;

    store.getStorage(id, ctrl.signal).then((s) => {
      if (!ctrl.signal.aborted) storage = s;
    }).catch((e: unknown) => {
      if (ctrl.signal.aborted) return;
      storage = null;
      loadError = e;
    }).finally(() => {
      if (!ctrl.signal.aborted) loading = false;
    });

    return () => ctrl.abort();
  });

  async function reload() {
    storage = await store.getStorage(id)
  }

  let fingerprintCopied = $state(false)
  async function copyFingerprint(value: string) {
    if (await copyText(value)) {
      fingerprintCopied = true
      showSuccessToast('Fingerprint copied')
      setTimeout(() => { fingerprintCopied = false }, 1500)
    } else {
      showErrorToast('Copy failed: clipboard access blocked')
    }
  }

  function startEdit() {
    if (!storage) return
    editName = storage.name
    editEndpoint = storage.endpoint
    editBlockSize = String(storage.blockSize ?? '')
    editDedup = storage.vmdiskDedup
    editTuning = tuningOf(storage.vmdiskTuning)
    void checkVolumes(storage)
    editAccessKey = ''
    editSecretKey = ''
    credTestPassed = false
    editing = true
  }

  function checkVolumes(storage: Storage) {
    volumeCheck = 'checking'
    const session = ++editSession
    api.volumes.list({ accountId: storage.account.id, storageId: storage.id, page: 1, limit: 1 })
      .then((res) => (res.pagination?.total ?? res.items.length) > 0 ? 'has-volumes' as const : 'none' as const)
      .catch(() => 'failed' as const)
      .then((v) => { if (session === editSession) volumeCheck = v })
  }

  function cancelEdit() {
    editing = false
  }

  async function handleUpdate(e: Event) {
    e.preventDefault()
    if (!canSave || !storage) return
    editSubmitting = true
    try {
      // The edit endpoint clears a description that the request leaves out, so send it back.
      const req: EditStorageRequest = { name: editName.trim(), description: storage.description ?? '' }
      const endpoint = editEndpoint.trim()
      if (!locationLocked) {
        if (endpoint && endpoint !== storage.endpoint) req.endpoint = endpoint
        if (editBlockSize && Number(editBlockSize) !== storage.blockSize) req.blockSize = Number(editBlockSize)
        if (editDedup !== storage.vmdiskDedup) req.vmdiskDedup = editDedup
      }
      const tuned = tuningInput(editTuning, storage.vmdiskTuning)
      if (tuned) req.vmdiskTuning = tuned
      if (editAccessKey.trim()) req.accessKey = editAccessKey.trim()
      if (editSecretKey.trim()) req.secretKey = editSecretKey.trim()
      await store.editStorage(id, req)
    } catch (err: unknown) {
      // The message is the server text, for example a refused change on a storage with volumes.
      handleApiError(err, 'Failed to update storage')
      editSubmitting = false
      return
    }
    editing = false
    showSuccessToast('Storage updated')
    try {
      await reload()
    } catch {
      showErrorToast('Storage updated, but the reload failed. Refresh the page.')
    } finally {
      editSubmitting = false
    }
  }

  const isObject = $derived(storage?.storageType === 'object')
  const isBlock = $derived(storage?.storageType === 'block')
  const maintenanceOn = $derived(!!storage?.directAccess)
  let maintenanceSubmitting = $state(false)

  // Opens BlockCopysets' servers-list register dialog from this page's top-level action row,
  // reusing that same dialog rather than duplicating its form.
  let addServerOpen = $state(false)

  // Maintenance mode ("direct access") makes a block storage bypass blockserv and hit its
  // backing object store directly, so blockserv can be safely stopped/upgraded. Flipping it
  // is operationally significant: gate behind a confirm dialog, then reload the record.
  function toggleMaintenance() {
    if (!storage || !auth.guard('storages', 'update')) return
    const next = !maintenanceOn
    dialog.confirm(
      next
        ? 'Enable maintenance mode'
        : 'Disable maintenance mode',
      next
        ? `Enable direct access on "${storage.name}"? Clients and gateways read the backing object store directly and fall back to blockserv only for objects not yet synced. Keep at least one blockserv instance running until it reports drain-ready (fully synced and no active clients streaming): stopping all instances early makes unsynced objects unreachable.`
        : `Disable direct access on "${storage.name}"? Clients and gateways will resume routing through blockserv. Ensure blockserv is running and healthy first.`,
      async () => {
        maintenanceSubmitting = true
        try {
          await store.setDirectAccess(id, (storage!).name, next);

          showSuccessToast(next
            ? 'Maintenance mode enabled'
            : 'Maintenance mode disabled');
        } catch(err: unknown) {
          handleApiError(err, 'Failed to update maintenance mode');

          throw err;
        } finally {
          maintenanceSubmitting = false
        }
      },
      next ? 'destructive' : 'default',
    )
  }
</script>

<svelte:head><title>{storage?.name ?? 'Storage'} · mountOS Admin</title></svelte:head>

<div class="space-y-6">
  <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
    <Button variant="ghost" size="sm" href="/storages" class="min-h-[44px] min-w-[44px] sm:min-h-6 sm:min-w-6" aria-label="Back to storages"><ArrowLeft class="h-4 w-4" /></Button>
    <h1 class="min-w-0 text-2xl font-bold tracking-tight wrap-anywhere">{storage?.name ?? 'Storage'}</h1>
    {#if storage}<Badge variant="outline" style="border-color: var(--pastel-storage); color: var(--pastel-storage-text)">Storage</Badge>{/if}
    {#if maintenanceOn}
      <Badge variant="warning" title="blockserv is bypassed; the backing object store is accessed directly">
        <Wrench class="size-3 mr-1" aria-hidden="true" />Maintenance
      </Badge>
    {/if}
  </div>
  {#if loading}
    <DetailSkeleton cards={[{ rows: 3, cols: 2 }]} />
  {:else if storage}
    <Card cornerBrackets>
      {#if editing}
        <form onsubmit={handleUpdate} class="flex flex-col gap-6" {@attach editFocus('edit-storage')}>
          <CardHeader><CardTitle>Edit Storage</CardTitle></CardHeader>
          <CardContent class="space-y-5">
            <div class="space-y-2">
              <Label for="edit-name">Name</Label>
              <Input id="edit-name" bind:value={editName} placeholder="Storage name" required aria-required="true" />
            </div>

            {#if locationLocked}
              <div class="grid gap-4 *:min-w-0 md:grid-cols-2">
                <div>
                  <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">Block Size</span>
                  <p class="mt-1 text-sm font-mono">{storage.blockSize ? formatBytes(storage.blockSize) : 'Default'}</p>
                </div>
                <div>
                  <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">VM Disk Dedup</span>
                  <p class="mt-1 text-sm">{storage.vmdiskDedup ? 'On' : 'Off'}</p>
                </div>
              </div>
            {:else}
              <div class="space-y-2">
                <Label id="edit-blockSize-label" for="edit-blockSize">Block Size</Label>
                <Select id="edit-blockSize" ariaLabelledby="edit-blockSize-label" bind:value={editBlockSize} options={BLOCK_SIZES} />
                <p class="text-xs text-muted-foreground">Chunk size for segmenting data written to the backing store.</p>
              </div>
              <div class="space-y-2">
                <Checkbox bind:checked={editDedup} label="Deduplicate VM disk chunks" aria-describedby="edit-dedup-help" />
                <p id="edit-dedup-help" class="text-xs text-muted-foreground">{DEDUP_HELP}</p>
              </div>
            {/if}

            <div class="space-y-2">
              <Label for="edit-endpoint">Endpoint{locationLocked ? ' (locked)' : ''}</Label>
              <Input id="edit-endpoint" bind:value={editEndpoint} disabled={locationLocked} aria-describedby="edit-endpoint-help" />
              <p id="edit-endpoint-help" class="text-xs text-muted-foreground" aria-live="polite">{locationHelp}</p>
              {#if volumeCheck === 'failed'}
                <Button variant="outline" size="sm" type="button" onclick={() => checkVolumes(storage!)}>Check again</Button>
              {/if}
            </div>
            {#if storage.bucket || storage.region || storage.base}
              <div class="grid gap-4 *:min-w-0 md:grid-cols-2">
                {#if storage.bucket}
                  <div>
                    <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">{editBucketLabel}</span>
                    <p class="mt-1 text-sm font-mono">{storage.bucket}</p>
                  </div>
                {/if}
                {#if storage.region}
                  <div>
                    <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">{providerRegionLabel}</span>
                    <p class="mt-1 text-sm font-mono">{storage.region}</p>
                  </div>
                {/if}
                {#if storage.base}
                  <div>
                    <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">Base Path</span>
                    <p class="mt-1 text-sm font-mono">{storage.base}</p>
                  </div>
                {/if}
              </div>
              <p class="text-xs text-muted-foreground">{LAYOUT_LOCK_HINT}</p>
            {/if}

            <TuningFields bind:values={editTuning} idPrefix="edit-tuning" />

            <Separator />

            <p class="text-sm font-medium">Update Credentials</p>
            <p class="text-xs text-muted-foreground">Leave blank to keep current credentials.</p>
            <div class="grid gap-4 *:min-w-0 md:grid-cols-2">
              <div class="space-y-2">
                <Label for="edit-accessKey">{editAccessKeyLabel}</Label>
                <Input id="edit-accessKey" bind:value={editAccessKey} placeholder={`New ${editAccessKeyLabel.toLowerCase()}`} autocomplete="off" />
              </div>
              <div class="space-y-2">
                <Label for="edit-secretKey">{editSecretKeyLabel}</Label>
                <SecretInput id="edit-secretKey" bind:value={editSecretKey} placeholder={`New ${editSecretKeyLabel.toLowerCase()}`} autocomplete="off" />
              </div>
            </div>

            {#if credsChanged && !credsBothFilled}
              <p class="text-xs text-destructive">Both access key and secret key are required when updating credentials.</p>
            {/if}

            {#if credsChanged && credsBothFilled}
              <BucketTester
                endpoint={storage.endpoint}
                region={storage.region ?? ''}
                bucket={storage.bucket ?? ''}
                accessKey={editAccessKey}
                secretKey={editSecretKey}
                providerType={storage.providerType}
                onresult={(passed) => { credTestPassed = passed }}
              />
            {/if}
          </CardContent>
          <CardFooter class="gap-4 [&_[data-slot=button]]:min-h-[44px] sm:[&_[data-slot=button]]:min-h-8">
            <Button variant="primary" type="submit" size="sm" class="cyberpunk-skewed-sm" disabled={!canSave}>
              {editSubmitting ? 'Saving…' : 'Save'}
            </Button>
            <Button variant="secondary" size="sm" type="button" onclick={cancelEdit} disabled={editSubmitting}>Cancel</Button>
          </CardFooter>
        </form>
      {:else}
        <CardHeader>
          <div class="flex items-center gap-3">
            <CardTitle class="min-w-0 flex-1 truncate" title={storage.name}>{storage.name}</CardTitle>
            {#if auth.can('storages', 'update')}
              <button type="button" id="edit-storage" onclick={startEdit}
                class="inline-flex items-center justify-center min-h-[44px] min-w-[44px] sm:min-h-6 sm:min-w-6 text-muted-foreground hover:text-primary transition-[color,opacity] focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded-sm"
                title="Edit storage" aria-label="Edit storage">
                <PencilIcon class="size-4" aria-hidden="true" />
              </button>
            {/if}
          </div>
        </CardHeader>
        <CardContent class="space-y-4">
          <div class="grid gap-4 *:min-w-0 md:grid-cols-2">
            <div>
              <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">Status</span>
              <div class="mt-1"><StatusBadge active={storage.isActive} /></div>
            </div>
            <div>
              <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">Type</span>
              <div class="mt-1 flex flex-wrap gap-2">
                <Badge variant="outline">{storage.storageType}</Badge>
                <Badge variant="secondary">{storage.providerType}</Badge>
              </div>
            </div>
          </div>

          {#if maintenanceOn}
            <div class="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 p-3 text-xs text-warning" role="status">
              <TriangleAlert class="size-4 shrink-0" aria-hidden="true" />
              <p>
                <span class="font-medium">Maintenance mode is active.</span>
                Clients and gateways read the backing object store directly and fall back to blockserv only for objects not yet synced. Keep at least one blockserv instance running until it reports drain‑ready (fully synced and no active clients streaming): stopping all instances early makes unsynced objects unreachable.
              </p>
            </div>
          {/if}

          <div class="grid gap-4 *:min-w-0 md:grid-cols-2">
            {#if storage.description}
              <div>
                <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">Description</span>
                <p class="mt-1 text-sm">{storage.description}</p>
              </div>
            {/if}
            {#if storage.blockSize}
              <div>
                <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">Block Size</span>
                <p class="mt-1 text-sm font-mono">{formatBytes(storage.blockSize)}</p>
              </div>
            {/if}
            <div>
              <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">VM Disk Dedup</span>
              <p class="mt-1 text-sm">{storage.vmdiskDedup ? 'On' : 'Off'}</p>
            </div>
            <div>
              <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">VM Disk Slow Link Tuning</span>
              <p class="mt-1 text-sm font-mono">{tuningSummary(storage.vmdiskTuning)}</p>
            </div>
          </div>

          <div class="grid gap-4 *:min-w-0 md:grid-cols-2">
            <div>
              <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">Region</span>
              <div class="mt-1 text-sm">
                <a
                  href="/regions/{storage.regionInfo.id}"
                  aria-label="View region {storage.regionInfo.name}"
                  class="tap-link inline-block hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                >{storage.regionInfo.name}</a>
              </div>
            </div>
            <div class="min-w-0">
              <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">Endpoint</span>
              <p class="mt-1 text-sm font-mono truncate" title={storage.endpoint}>{storage.endpoint}</p>
            </div>
            {#if storage.bucket}
              <div>
                <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">{editBucketLabel}</span>
                <p class="mt-1 text-sm font-mono">{storage.bucket}</p>
              </div>
            {/if}
            {#if storage.region}
              <div>
                <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">{providerRegionLabel}</span>
                <p class="mt-1 text-sm font-mono">{storage.region}</p>
              </div>
            {/if}
            {#if storage.base}
              <div>
                <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">Base Path</span>
                <p class="mt-1 text-sm font-mono">{storage.base}</p>
              </div>
            {/if}
            {#if storage.physicalFingerprint}
              <div class="md:col-span-2">
                <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground" title="Identifies the backing bucket/prefix; storages sharing this value can move volumes between them">Physical Fingerprint</span>
                <div class="mt-1 flex items-center gap-2">
                  <code
                    class="min-w-0 break-all rounded-sm bg-muted px-2 py-1 font-mono text-xs"
                  >{storage.physicalFingerprint}</code>

                  <button
                    type="button"
                    onclick={() => copyFingerprint((storage!).physicalFingerprint!)}
                    class="shrink-0 inline-flex items-center justify-center min-h-[44px] min-w-[44px] sm:min-h-6 sm:min-w-6 text-muted-foreground hover:text-primary focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring rounded-sm transition-[color,opacity]"
                    title="Copy full fingerprint" aria-label="Copy full physical fingerprint">
                    {#if fingerprintCopied}<CheckIcon class="size-3.5 text-primary" aria-hidden="true" />{:else}<CopyIcon class="size-3.5" aria-hidden="true" />{/if}
                  </button>
                </div>
              </div>
            {/if}
          </div>
        </CardContent>
        <CardFooter class="gap-2 [&_[data-slot=button]]:min-h-[44px] sm:[&_[data-slot=button]]:min-h-8">
          {#if isObject}
            <Button variant="outline" size="sm" disabled={bucketTesting} onclick={runBucketTest}>
              {#if bucketTesting}
                <Loader2 class="h-4 w-4 animate-spin" />
              {:else}
                <FlaskConical class="h-4 w-4" />
              {/if}
              {bucketTesting ? 'Testing…' : 'Test Bucket'}
            </Button>
          {/if}
          {#if auth.can('volumes', 'create')}
            <Button variant="outline" size="sm" href="/volumes/create?storageId={storage.id}" class="gap-1.5">
              <DatabaseIcon class="h-4 w-4" />
              Create Volume
            </Button>
          {/if}
          {#if isBlock && auth.can('storages', 'update')}
            <Button variant="outline" size="sm" class="gap-1.5" onclick={() => { addServerOpen = true }}>
              <ServerIcon class="h-4 w-4" />
              Add Copyset
            </Button>
          {/if}
          {#if isBlock && storage.isActive && auth.can('storages', 'update')}
            <Button variant={maintenanceOn ? 'primary' : 'outline'} size="sm" class="gap-1.5"
              disabled={maintenanceSubmitting} onclick={toggleMaintenance}>
              {#if maintenanceSubmitting}
                <Loader2 class="h-4 w-4 animate-spin" />
              {:else}
                <Wrench class="h-4 w-4" />
              {/if}
              {maintenanceOn ? 'Disable Maintenance' : 'Enable Maintenance'}
            </Button>
          {/if}
          {#if storage.isActive && auth.can('storages', 'update')}
            <Button
              variant="destructive"
              size="sm"
              onclick={() => {
                if (!auth.guard('storages', 'update')) return;

                dialog.confirm('Deactivate', `Permanently deactivate "${(storage!).name}"? All volumes on this storage must be deactivated first.`, () => store.deactivateStorage(id), 'destructive');
              }}
            >Deactivate</Button>
          {/if}
        </CardFooter>
      {/if}
    </Card>

    {#if isObject}
      {#key volumesRefreshKey}
        <StorageVolumes storageId={storage.id} accountId={storage.account.id} />
      {/key}
    {:else}
      <BlockCopysets
        storageId={storage.id}
        regionId={storage.regionInfo.id}
        accountId={storage.account.id}
        directAccess={maintenanceOn}
        canUpdate={auth.can('storages', 'update')}
        volumesRefreshKey={volumesRefreshKey}
        bind:addServerOpen
      />
    {/if}

    {#if storage.physicalFingerprint}
      <CompatibleStorages
        storageId={storage.id}
        storageType={storage.storageType}
        onmoved={() => { volumesRefreshKey += 1 }}
      />
    {/if}
  {:else}
    <DetailError error={loadError} noun="Storage" onRetry={() => attempt++} />
  {/if}
</div>
<ConfirmDialog bind:open={dialog.open} title={dialog.title} description={dialog.desc} variant={dialog.variant} onConfirm={dialog.action} />
