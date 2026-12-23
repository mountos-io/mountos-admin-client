<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { useAuth } from '#lib/core/stores/auth.svelte.js';
  import { showErrorToast } from '#lib/core/utils/toast.js';
  import NodeDetail from '#lib/components/shared/NodeDetail.svelte';

  const auth = useAuth();
  const regionId = $derived(Number(page.params.regionId));
  const nodeId = $derived(page.params.nodeId ?? '');

  $effect(() => {
    if (!auth.loading && !auth.can('serviceNodes', 'read')) {
      showErrorToast('Access denied')
      goto('/', { replaceState: true })
    }
  })
</script>

<svelte:head><title>Node {nodeId} · mountOS Admin</title></svelte:head>

{#if auth.can('serviceNodes', 'read')}
  <NodeDetail
    regionId={regionId}
    nodeId={nodeId}
    basePath="/regions"
  />
{/if}
