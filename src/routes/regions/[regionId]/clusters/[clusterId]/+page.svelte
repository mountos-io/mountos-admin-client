<script lang="ts">
  import { tick } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { useClusters } from '#lib/core/stores/clusters.svelte.js';
  import { useAuth } from '#lib/core/stores/auth.svelte.js';
  import { Badge } from '#lib/components/ui/badge/index.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Card, CardContent, CardHeader, CardTitle } from '#lib/components/ui/card/index.js';
  import Input from '#lib/components/ui/input/input.svelte';
  import Label from '#lib/components/ui/label/label.svelte';
  import DetailError from '#lib/components/shared/DetailError.svelte';
  import { badAddress } from '#lib/core/api/errors.js';
  import { editFocus } from '#lib/core/utils/focus.js';
  import DetailSkeleton from '#lib/components/shared/DetailSkeleton.svelte';
  import DeactivateClusterDialog from '#lib/components/shared/DeactivateClusterDialog.svelte';
  import { formatRelative } from '#lib/core/utils/format.js';
  import { showSuccessToast, showErrorToast, handleApiError } from '#lib/core/utils/toast.js';
  import { copyText } from '#lib/core/utils/clipboard.js';
  import Copy from '@lucide/svelte/icons/copy';
  import { isClusterNameValid, clusterNameErrorMessage } from '#lib/core/utils/validation.js';
  import type { MetadataCluster } from '#lib/core/api/types.js';

  const regionId = $derived(Number(page.params.regionId));
  const clusterId = $derived(Number(page.params.clusterId));
  const store = useClusters();
  const auth = useAuth();
  let cluster = $state<MetadataCluster | null>(null);
  let loading = $state(true);
  let editing = $state(false);
  let nameDraft = $state('');
  let renameSubmitting = $state(false);
  let deactivateOpen = $state(false);
  let nameInputEl = $state<HTMLInputElement | null>(null);
  const renameError = $derived(clusterNameErrorMessage(nameDraft));
  const renameValid = $derived(isClusterNameValid(nameDraft));
  const renameUnchanged = $derived(!!cluster && nameDraft.trim() === cluster.name);

  let loadError = $state.raw<unknown>(null);

  async function load() {
    if (!regionId || !clusterId) {
      loadError = badAddress();
      loading = false;
      return;
    }

    loading = true;
    loadError = null;

    try {
      cluster = await store.getCluster(regionId, clusterId)
      nameDraft = cluster.name
    } catch (err: unknown) {
      loadError = err
    } finally {
      loading = false
    }
  }
  $effect(() => { load() })

  async function startEdit() {
    editing = true
    await tick()
    nameInputEl?.select()
  }

  function cancelEdit() {
    editing = false
    if (cluster) nameDraft = cluster.name
  }

  async function saveName() {
    if (!cluster || !renameValid || renameUnchanged) return
    renameSubmitting = true
    try {
      await store.editCluster(regionId, clusterId, { name: nameDraft.trim() })
      showSuccessToast('Cluster updated')
      editing = false
      await load()
    } catch (e) {
      handleApiError(e, 'Failed to update cluster')
    } finally {
      renameSubmitting = false
    }
  }

  async function makeDefault() {
    try {
      await store.setDefault(regionId, clusterId)
      showSuccessToast('Default cluster updated')
      await load()
    } catch (e) {
      handleApiError(e, 'Failed to set default')
    }
  }

  async function toggleReady(target: boolean) {
    try {
      await store.setReady(regionId, clusterId, { ready: target })
      showSuccessToast(target ? 'Cluster marked ready' : 'Cluster marked not-ready')
      await load()
    } catch (e) {
      handleApiError(e, 'Failed to update ready flag')
    }
  }

  async function deactivate() {
    try {
      await store.deactivate(regionId, clusterId)
      showSuccessToast('Cluster deactivated')
      goto(`/regions/${regionId}/clusters`)
    } catch (e) {
      handleApiError(e, 'Failed to deactivate')
      throw e
    }
  }
</script>

<svelte:head><title>Cluster · mountOS Admin</title></svelte:head>

<div class="mx-auto max-w-3xl space-y-4">
  <h1 class="sr-only">{cluster ? `Cluster ${cluster.name}` : 'Cluster'}</h1>
  {#if loading && !cluster}
    <DetailSkeleton cards={[{ rows: 3, cols: 2 }]} />
  {:else if !cluster}
    <DetailError error={loadError} noun="Cluster" onRetry={load} />
  {:else}
    <Card cornerBrackets>
      <CardHeader>
        <CardTitle>
          {#if editing}
            <form
              class="flex flex-wrap items-start gap-2"
              {@attach editFocus('rename-cluster')}
              onsubmit={(e) => { e.preventDefault(); saveName() }}
            >
              <div class="flex min-w-0 flex-1 flex-col gap-1">
                <Label for="cluster-rename" class="sr-only">Cluster name</Label>
                <Input
                  id="cluster-rename"
                  bind:value={nameDraft}
                  bind:ref={nameInputEl}
                  class="max-w-xs"
                  autocomplete="off"
                  aria-invalid={!!renameError || undefined}
                  aria-describedby={renameError ? 'cluster-rename-error' : undefined}
                />
                {#if renameError}
                  <p id="cluster-rename-error" class="text-destructive text-sm" role="alert">{renameError}</p>
                {/if}
              </div>
              <div class="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  type="submit"
                  disabled={!renameValid || renameUnchanged || renameSubmitting}
                >
                  {renameSubmitting ? 'Saving…' : 'Save'}
                </Button>
                <Button size="sm" variant="outline" type="button" onclick={cancelEdit} disabled={renameSubmitting}>Cancel</Button>
              </div>
            </form>
          {:else}
            <div class="flex items-center gap-2">
              <span>{cluster.name}</span>
              {#if !auth.isUserRole}
                <Button id="rename-cluster" size="sm" variant="outline" onclick={startEdit}>Rename</Button>
              {/if}
            </div>
          {/if}
        </CardTitle>
      </CardHeader>
      <CardContent class="space-y-4">
        <div class="grid grid-cols-1 gap-4 text-base sm:grid-cols-2">
          <div>
            <span class="text-muted-foreground text-sm font-medium">State</span>
            <div class="mt-1 flex flex-wrap gap-1">
              {#if cluster.defaultCluster}<Badge variant="secondary">default</Badge>{/if}
              {#if cluster.isReady}<Badge variant="success">ready</Badge>{:else}<Badge variant="warning">not ready</Badge>{/if}
              {#if !cluster.isActive}<Badge variant="destructive">deactivated</Badge>{/if}
            </div>
          </div>
          <div>
            <span class="text-muted-foreground text-sm font-medium">Updated</span>
            <div class="mt-1">{formatRelative(cluster.updatedAt)}</div>
          </div>
          <div class="sm:col-span-2">
            <span class="text-muted-foreground text-sm font-medium">Export ID</span>
            <div class="mt-1 inline-flex items-center gap-1 font-mono text-xs break-all">
              {cluster.exportId}
              <button
                type="button"
                title="Copy Export ID" aria-label="Copy Export ID {cluster.exportId}"
                class="inline-flex items-center justify-center min-h-[44px] min-w-[44px] sm:min-h-6 sm:min-w-6 p-1.5 -m-1.5 text-muted-foreground hover:text-foreground transition-colors rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onclick={async () => {
                  if (await copyText((cluster!).exportId)) showSuccessToast('Copied to clipboard'); else showErrorToast('Failed to copy');
                }}
              >
                <Copy class="size-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>

        {#if !auth.isUserRole}
        <div class="flex flex-wrap gap-2 pt-2">
          {#if !cluster.defaultCluster && cluster.isActive}
            <Button size="sm" variant="outline" onclick={makeDefault}>Mark default</Button>
          {/if}
          {#if !cluster.isReady}
            <Button size="sm" variant="outline" onclick={() => toggleReady(true)}>Mark ready</Button>
          {:else if !cluster.defaultCluster}
            <Button size="sm" variant="outline" onclick={() => toggleReady(false)}>Mark not-ready</Button>
          {/if}
          {#if !cluster.defaultCluster && cluster.isActive}
            <Button size="sm" variant="destructive" onclick={() => { deactivateOpen = true }}>Deactivate</Button>
          {/if}
        </div>
        {/if}
      </CardContent>
    </Card>

    <DeactivateClusterDialog bind:open={deactivateOpen} clusterName={cluster.name} onConfirm={deactivate} />
  {/if}
</div>
