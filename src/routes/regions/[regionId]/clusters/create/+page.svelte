<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { useClusters } from '#lib/core/stores/clusters.svelte.js';
  import { useAuth } from '#lib/core/stores/auth.svelte.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '#lib/components/ui/card/index.js';
  import Input from '#lib/components/ui/input/input.svelte';
  import Label from '#lib/components/ui/label/label.svelte';
  import { showSuccessToast, showErrorToast, handleApiError } from '#lib/core/utils/toast.js';
  import { isClusterNameValid, clusterNameErrorMessage } from '#lib/core/utils/validation.js';

  const regionId = $derived(Number(page.params.regionId));
  const store = useClusters();
  const auth = useAuth();

  $effect(() => {
    if (!auth.loading && auth.isUserRole) {
      showErrorToast('Access denied')
      goto('/', { replaceState: true })
    }
  })

  let name = $state('');
  let submitting = $state(false);
  const nameValid = $derived(isClusterNameValid(name));
  const nameError = $derived(clusterNameErrorMessage(name));

  async function handleSubmit(e: Event) {
    e.preventDefault()
    if (!nameValid) return
    submitting = true
    try {
      await store.createCluster(regionId, { name: name.trim() })
      showSuccessToast('Cluster created')
      goto(`/regions/${regionId}/clusters`)
    } catch (err) {
      handleApiError(err, 'Failed to create cluster')
    } finally {
      submitting = false
    }
  }
</script>

<svelte:head><title>Create Cluster · mountOS Admin</title></svelte:head>

<div class="mx-auto max-w-lg space-y-6">
  <h1 class="sr-only">Create region cluster</h1>
  <Card cornerBrackets>
    <CardHeader>
      <CardTitle>Create region cluster</CardTitle>
      <CardDescription>Clusters group instances inside a region. New clusters start not-ready.</CardDescription>
    </CardHeader>
    <CardContent>
      <form onsubmit={handleSubmit} class="space-y-4">
        <div class="space-y-2">
          <Label for="name">Name</Label>
          <Input id="name" bind:value={name} placeholder="e.g. tenant-acme" required aria-required="true" autocomplete="off" aria-invalid={!!nameError || undefined} aria-describedby={nameError ? 'name-error' : undefined} />
          {#if nameError}
            <p id="name-error" class="text-destructive text-sm" role="alert">{nameError}</p>
          {/if}
        </div>
        <div class="flex flex-wrap gap-3 pt-2">
          <Button variant="primary" type="submit" disabled={submitting || !nameValid}>
            {submitting ? 'Creating…' : 'Create cluster'}
          </Button>
          <Button variant="outline" type="button" onclick={() => goto(`/regions/${regionId}/clusters`)}>
            Cancel
          </Button>
        </div>
      </form>
    </CardContent>
  </Card>
</div>
