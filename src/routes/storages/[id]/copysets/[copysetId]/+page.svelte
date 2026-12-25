<script lang="ts">
  // Copyset detail page: a copyset's two members shown together,
  // each in its own tab, rather than as two disconnected node-detail visits. Reached from
  // NodeGrid's per-cell detail link and ServersList's own copyset link.
  // Self-fetches by (storageId, copysetId) so a direct link/refresh works without the caller's
  // in-memory topology. Polls copyset status on the same POLL_INTERVAL_MS as
  // BlockCopysets.svelte's list-page poll while the copyset is draining, so the backlog/elapsed
  // banner above doesn't go stale on a page the operator opened specifically to watch it.
  import { page } from '$app/state';

  import { goto } from '$app/navigation';
  import { useAuth } from '#lib/core/stores/auth.svelte.js';
  import { useStorages } from '#lib/core/stores/storages.svelte.js';
  import { api } from '#lib/core/stores/client.svelte.js';
  import { showErrorToast, showSuccessToast, handleApiError } from '#lib/core/utils/toast.js';
  import { ApiError, badAddress } from '#lib/core/api/errors.js';
  import { errorText, fullSentence } from '#lib/core/utils/message.js';
  import { groupNodesByVolume } from '#lib/core/utils/nodes.js';
  import { isCopysetState } from '#lib/core/api/copyset-ui-types.js';
  import { formatDuration } from '#lib/core/utils/format.js';
  import { Card, CardHeader, CardTitle, CardContent } from '#lib/components/ui/card/index.js';
  import { Badge } from '#lib/components/ui/badge/index.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Input } from '#lib/components/ui/input/index.js';
  import Label from '#lib/components/ui/label/label.svelte';
  import DetailError from '#lib/components/shared/DetailError.svelte';
  import LoadError from '#lib/components/shared/LoadError.svelte';
  import DetailSkeleton from '#lib/components/shared/DetailSkeleton.svelte';
  import CopysetStateBadge from '#lib/components/shared/CopysetStateBadge.svelte';
  import ConfirmDialog from '#lib/components/shared/ConfirmDialog.svelte';
  import { useConfirmDialog } from '#lib/stores/confirm-dialog.svelte.js';
  import NodeDetail from '#lib/components/shared/NodeDetail.svelte';
  import * as Tabs from '#lib/components/ui/tabs/index.js';
  import type { Copyset, BlockVolume, ServiceNode, Storage } from '#lib/core/api/types.js';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import UserX from '@lucide/svelte/icons/user-x';
  import Plus from '@lucide/svelte/icons/plus';

  const POLL_INTERVAL_MS = 15_000;
  const storageId = $derived(Number(page.params.id));
  const copysetId = $derived(page.params.copysetId ?? '');
  const store = useStorages();
  const auth = useAuth();
  const canUpdate = $derived(auth.can('storages', 'update'));
  let storage = $state<Storage | null>(null);
  let copyset = $state<Copyset | null>(null);
  let blockVolumesById = $state<Map<string, BlockVolume>>(new Map());
  let nodesByVolume = $state<Map<string, ServiceNode[]>>(new Map());
  let loading = $state(true);
  let loadError = $state.raw<unknown>(null);
  let topologyError = $state('');
  let attempt = $state(0); // Retry adds one, which loads the page again

  $effect(() => {
    if (!auth.loading && !auth.can('storages', 'read')) {
      showErrorToast('Access denied')
      goto('/', { replaceState: true })
    }
  })

  // Sequence guard: a slower in-flight request (poll tick, mount) must never overwrite state
  // with an older snapshot than one that already landed. Mirrors BlockCopysets.svelte's own
  // copysetsSeq guard.
  let copysetSeq = 0

  async function refreshCopysetStatus(id: number, cid: string, signal?: AbortSignal) {
    const seq = ++copysetSeq
    const c = await store.getCopysetStatus(id, cid, signal)
    if (signal?.aborted || seq !== copysetSeq) return
    copyset = c
  }

  // Pool membership + service-node topology, split out from refreshCopysetStatus so a
  // mutation (mark member lost, fill a vacant slot) can refresh both without re-running the
  // whole mount effect.
  async function refreshTopology(id: number, regionId: number, signal?: AbortSignal) {
    const volumes = await store.listBlockVolumes(id, signal)
    if (signal?.aborted) return
    blockVolumesById = new Map(volumes.map((v) => [v.id, v]))
    const nodes = await api.serviceNodes.list(regionId, 'blockserv', undefined, undefined, undefined, signal)
    if (signal?.aborted) return
    nodesByVolume = groupNodesByVolume(nodes)
    topologyError = ''
  }

  // Without the topology the members are unknown, so the member panels must not show them as missing.
  async function loadTopology(id: number, regionId: number, signal?: AbortSignal) {
    try {
      await refreshTopology(id, regionId, signal)
    } catch (e: unknown) {
      if (!signal?.aborted) topologyError = errorText(e, 'The members did not load.')
    }
  }

  $effect(() => {
    const id = storageId;
    const cid = copysetId;

    void attempt;
    if (Number.isNaN(id) || !cid) {
      loading = false;
      loadError = badAddress();

      return;
    }

    const ctrl = new AbortController();

    loading = true;
    loadError = null;
    topologyError = '';

    (async () => {
      const [s] = await Promise.all([
        store.getStorage(id),
        refreshCopysetStatus(id, cid, ctrl.signal)
      ]);

      if (ctrl.signal.aborted) return;

      storage = s;
      await loadTopology(id, s.regionInfo.id, ctrl.signal);
    })().catch((e: unknown) => {
      if (!ctrl.signal.aborted) loadError = e;
    }).finally(() => {
      if (!ctrl.signal.aborted) loading = false;
    });

    return () => ctrl.abort();
  });

  // Refetches the copyset (and, since a slot's membership changed, the pool topology too) so
  // the member panels reflect the new state right away, without a full page reload.
  async function refreshAfterMutation() {
    if (!storage) return
    await Promise.all([refreshCopysetStatus(storageId, copysetId), loadTopology(storageId, storage.regionInfo.id)])
  }

  const dialog = useConfirmDialog()

  // Second-stage force confirmation, offered only after a plain mark-lost attempt is
  // refused specifically because the member's service node is not yet confirmed
  // deactivated. Kept as separate dialog state from `dialog` above so the routine
  // confirmation's own close doesn't race this one's open.
  let forceMarkLostOpen = $state(false);

  let forceMarkLostBlockVolumeId = $state('');
  let forceMarkLostReason = $state('');

  async function attemptMarkLost(blockVolumeId: string) {
    try {
      await store.markMemberLost(storageId, copysetId, { blockVolumeId })
      showSuccessToast('Member marked lost')
      await refreshAfterMutation()
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 409 && err.message.includes('not confirmed deactivated')) {
        forceMarkLostBlockVolumeId = blockVolumeId
        forceMarkLostReason = err.message
        forceMarkLostOpen = true
        return
      }
      throw err
    }
  }

  async function handleForceMarkLost() {
    await store.markMemberLost(storageId, copysetId, { blockVolumeId: forceMarkLostBlockVolumeId, force: true })
    showSuccessToast('Member marked lost (forced)')
    await refreshAfterMutation()
  }

  function handleMarkLostClick(member: BlockVolume) {
    dialog.confirm(
      'Mark this member lost?',
      `This permanently removes ${member.name || 'this member'} from its copyset slot. The slot opens up for a replacement member right away; the other member keeps serving throughout. This can't be undone.`,
      () => attemptMarkLost(member.id),
      'destructive',
      'Mark lost',
    )
  }

  let fillVacantFailureDomainA = $state('')
  let fillVacantFailureDomainB = $state('')
  let fillVacantSubmittingA = $state(false)
  let fillVacantSubmittingB = $state(false)

  async function handleFillVacantSlot(e: Event, slot: 'a' | 'b') {
    e.preventDefault()
    const failureDomain = (slot === 'a' ? fillVacantFailureDomainA : fillVacantFailureDomainB).trim() || undefined
    if (slot === 'a') fillVacantSubmittingA = true
    else fillVacantSubmittingB = true
    try {
      await store.addCopysetMember(storageId, copysetId, { failureDomain })
      showSuccessToast('Member added')
      if (slot === 'a') fillVacantFailureDomainA = ''
      else fillVacantFailureDomainB = ''
      await refreshAfterMutation()
    } catch (err: unknown) {
      handleApiError(err, 'Failed to add member')
    } finally {
      if (slot === 'a') fillVacantSubmittingA = false
      else fillVacantSubmittingB = false
    }
  }

  // Keeps the draining banner's backlog/elapsed-time readout live without a manual reload.
  // Effect-scoped cleanup (rather than BlockCopysets.svelte's module-level pollActive flag)
  // so switching to a different copyset while this page stays mounted stops the old poll
  // before any new one starts, instead of leaking a poll bound to the previous copysetId.
  $effect(() => {
    const id = storageId;
    const cid = copysetId;

    if (loading || copyset?.state !== 'draining') return;

    let active = true;
    let handle: ReturnType<typeof setTimeout>;
    let abort: AbortController | undefined;

    const tick = async () => {
      abort = new AbortController()
      try {
        await refreshCopysetStatus(id, cid, abort.signal)
      } catch {
        // A transient poll failure just keeps the last-known-good copyset state on screen.
      }

      if (active) handle = setTimeout(tick, POLL_INTERVAL_MS);
    };

    handle = setTimeout(tick, POLL_INTERVAL_MS);

    return () => {
      active = false;
      clearTimeout(handle);
      abort?.abort();
    };
  });

  const memberA = $derived(copyset?.memberA ? blockVolumesById.get(copyset.memberA) : undefined);
  const memberB = $derived(copyset?.memberB ? blockVolumesById.get(copyset.memberB) : undefined);
  const nodesA = $derived(copyset?.memberA ? nodesByVolume.get(copyset.memberA) ?? [] : []);
  const nodesB = $derived(copyset?.memberB ? nodesByVolume.get(copyset.memberB) ?? [] : []);

  // The commit hash comes from the first registered blockserv for a member; a member with
  // zero or duplicate registrations is already flagged by memberPanel's own warnings, so
  // this just reads whichever process is showing.
  function commitHashOf(nodes: ServiceNode[]): string | null {
    const raw = nodes[0]?.metadata?.['commitHash']
    return typeof raw === 'string' && raw ? raw : null
  }
  const commitA = $derived(commitHashOf(nodesA))
  const commitB = $derived(commitHashOf(nodesB))
  // Only a real mismatch (both hashes known and different) is alarming. A missing hash on
  // either side just predates this feature's rollout on that binary, not a live mismatch.
  const commitMismatch = $derived(!!commitA && !!commitB && commitA !== commitB)

  // Backlog is only a confirmed number once both members have been observed at least once;
  // a null/undefined count means "not yet observed," not zero. Mirrors ServersList's own gate.
  const backlogKnown = $derived(typeof copyset?.pendingSyncJobsA === 'number' && typeof copyset?.pendingSyncJobsB === 'number');

  const pendingTotal = $derived((copyset?.pendingSyncJobsA ?? 0) + (copyset?.pendingSyncJobsB ?? 0));

  // NodeDetail keeps its live stats/polling state in a single app-wide store (useNodes()),
  // not per-instance, so mounting both members' NodeDetail at once would have them clobber
  // each other's stats. Bits-ui keeps both Tabs.Content panels mounted (just hidden), so the
  // member markup itself is gated on the active tab to guarantee only one NodeDetail exists
  // at a time; switching tabs unmounts the old one (its own onDestroy clears the store) before
  // the new one mounts.
  let activeTab = $state('a')
</script>

<svelte:head><title>Copyset · mountOS Admin</title></svelte:head>

{#snippet memberPanel(member: BlockVolume | undefined, nodes: ServiceNode[], regionId: number, slot: 'a' | 'b')}
  {#if !member}
    <div class="rounded-lg border border-dashed p-4 space-y-3">
      <p class="text-sm text-muted-foreground">
        No member assigned. This copyset is in the defensive 0/1-member edge case: treat it as
        degraded, not normally formed.
      </p>
      {#if canUpdate && copyset?.state === 'active'}
        {@const submitting = slot === 'a' ? fillVacantSubmittingA : fillVacantSubmittingB}
        <form onsubmit={(e) => handleFillVacantSlot(e, slot)} class="space-y-2">
          <Label for={`fill-vacant-domain-${slot}`}>Failure domain (optional)</Label>
          <Input id={`fill-vacant-domain-${slot}`} maxlength={98} placeholder="e.g. rack-1" autocomplete="off"
            value={slot === 'a' ? fillVacantFailureDomainA : fillVacantFailureDomainB}
            oninput={(e: Event) => {
              const v = (e.target as HTMLInputElement).value
              if (slot === 'a') fillVacantFailureDomainA = v; else fillVacantFailureDomainB = v
            }} />
          <p class="text-xs text-muted-foreground">Leave blank to skip the check. A value matching the other member's own domain is refused.</p>
          <Button type="submit" variant="outline" size="sm" class="gap-1.5" disabled={submitting}>
            <Plus class="size-4" aria-hidden="true" /> {submitting ? 'Adding...' : 'Fill vacant slot'}
          </Button>
        </form>
      {/if}
    </div>
  {:else if nodes.length === 0}
    <div class="space-y-3">
      <div class="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
        No blockserv registered for {member.name || 'this member'} yet.
      </div>
      {#if canUpdate && copyset?.state === 'active'}
        <Button variant="destructive" size="sm" class="gap-1.5" onclick={() => handleMarkLostClick(member)}>
          <UserX class="size-4" aria-hidden="true" /> Mark member lost
        </Button>
      {/if}
    </div>
  {:else}
    {#if nodes.length > 1}
      <div class="mb-4 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
        <TriangleAlert class="size-4 shrink-0" aria-hidden="true" />
        <p>{nodes.length} blockserv processes are serving {member.name || 'this member'}. Each member should have exactly one; showing the first.</p>
      </div>
    {/if}
    {#if canUpdate && copyset?.state === 'active'}
      <div class="mb-4">
        <Button variant="destructive" size="sm" class="gap-1.5" onclick={() => handleMarkLostClick(member)}>
          <UserX class="size-4" aria-hidden="true" /> Mark member lost
        </Button>
      </div>
    {/if}
    <NodeDetail regionId={regionId} nodeId={nodes[0].nodeId} basePath="/nodes" />
  {/if}
{/snippet}

<div class="space-y-5">
  <div class="flex items-center gap-3">
    <Button variant="ghost" size="sm" href={`/storages/${storageId}`}
      class="min-h-[44px] min-w-[44px] sm:min-h-6 sm:min-w-6" aria-label="Back to storage">
      <ArrowLeft class="h-4 w-4" />
    </Button>
    <div class="min-w-0">
      <h1 class="text-xl font-bold tracking-tight">Copyset</h1>
      {#if !Number.isNaN(storageId)}
        <a href={`/storages/${storageId}`} title={storage?.name ?? `Storage #${storageId}`} class="tap-link inline-block max-w-full truncate text-sm text-muted-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm">{storage?.name ?? `Storage #${storageId}`}</a>
      {/if}
    </div>
  </div>

  {#if loading}
    <DetailSkeleton cards={[{ rows: 2, cols: 2, title: false }, { rows: 6, cols: 3, title: true }]} />
  {:else if loadError || !copyset}
    <DetailError error={loadError} noun="Copyset" onRetry={() => attempt++} />
  {:else}
    <Card cornerBrackets>
      <CardHeader>
        <div class="flex flex-wrap items-center gap-3">
          <CardTitle class="min-w-0 flex-1" title={copyset.name}>{copyset.name}</CardTitle>
          {#if commitMismatch}
            <Badge variant="warning" class="gap-1 shrink-0"
              title={`Member A is on commit ${commitA}, Member B is on commit ${commitB}. These two servers are running different builds; replication between them needs matching versions.`}>
              <TriangleAlert class="size-3.5" aria-hidden="true" /> Build mismatch
            </Badge>
          {/if}
          {#if isCopysetState(copyset.state)}
            <CopysetStateBadge state={copyset.state} />
          {:else}
            <Badge variant="destructive" title="Unrecognized copyset state, treat as unsafe to act on">{copyset.state}</Badge>
          {/if}
        </div>
      </CardHeader>
      <CardContent class="space-y-4">
        <div class="grid gap-4 md:grid-cols-2">
          <div class="min-w-0">
            <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">ID</span>
            <p class="mt-1 text-sm font-mono break-all">{copyset.id}</p>
          </div>
          <div>
            <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground" title="Volumes currently drawing this copyset into their working set">Volumes</span>
            <p class="mt-1 text-sm font-mono">{copyset.volumeCount}</p>
          </div>
          <div>
            <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">Member A</span>
            <p class="mt-1 text-sm">{memberA?.name ?? (topologyError ? 'Unknown' : '·')}</p>
            {#if commitA}<p class="mt-0.5 text-xs font-mono {commitMismatch ? 'text-warning' : 'text-muted-foreground'}">{commitA}</p>{/if}
          </div>
          <div>
            <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">Member B</span>
            <p class="mt-1 text-sm">{memberB?.name ?? (topologyError ? 'Unknown' : '·')}</p>
            {#if commitB}<p class="mt-0.5 text-xs font-mono {commitMismatch ? 'text-warning' : 'text-muted-foreground'}">{commitB}</p>{/if}
          </div>
        </div>

        {#if copyset.tags.length > 0}
          <div>
            <span class="text-sm uppercase tracking-wider font-semibold text-muted-foreground">Tags</span>
            <div class="mt-1 flex flex-wrap gap-1">
              {#each copyset.tags as tag (tag)}<Badge variant="outline" class="text-xs">{tag}</Badge>{/each}
            </div>
          </div>
        {/if}

        {#if copyset.state === 'draining'}
          <p class="text-sm text-warning">
            {#if backlogKnown}
              Draining. {pendingTotal} object{pendingTotal === 1 ? '' : 's'} left to sync.
            {:else}
              Draining. Sync backlog unknown.
            {/if}
            {#if copyset.drainStartedAt}Started {formatDuration(copyset.drainStartedAt)} ago.{/if}
          </p>
        {:else if copyset.state === 'synced_drained'}
          <p class="text-sm text-muted-foreground">Fully synced. Ready to retire.</p>
        {:else if copyset.state === 'retired'}
          <p class="text-sm text-muted-foreground">
            Retired. Members are detached; find them in Pool Members on the storage page to
            remove them or pair them into a different copyset.
          </p>
        {/if}
      </CardContent>
    </Card>

    {#if topologyError}
      <LoadError message={topologyError} onRetry={() => storage && loadTopology(storageId, storage.regionInfo.id)} />
    {:else if storage}
      <Tabs.Root bind:value={activeTab}>
        <Tabs.List>
          <Tabs.Trigger value="a" class="min-w-0 max-w-full"><span class="truncate" title={memberA?.name}>Member A{memberA?.name ? ` · ${memberA.name}` : ''}</span></Tabs.Trigger>
          <Tabs.Trigger value="b" class="min-w-0 max-w-full"><span class="truncate" title={memberB?.name}>Member B{memberB?.name ? ` · ${memberB.name}` : ''}</span></Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="a">
          {#if activeTab === 'a'}
            {@render memberPanel(memberA, nodesA, storage.regionInfo.id, 'a')}
          {/if}
        </Tabs.Content>
        <Tabs.Content value="b">
          {#if activeTab === 'b'}
            {@render memberPanel(memberB, nodesB, storage.regionInfo.id, 'b')}
          {/if}
        </Tabs.Content>
      </Tabs.Root>
    {/if}
  {/if}
</div>

<ConfirmDialog bind:open={dialog.open} title={dialog.title} description={dialog.desc} variant={dialog.variant} confirmLabel={dialog.confirmLabel} onConfirm={dialog.action} />

<ConfirmDialog bind:open={forceMarkLostOpen} title="Force mark this member lost?"
  description={`${fullSentence(forceMarkLostReason)} Forcing marks it lost anyway, even though its service node is not confirmed deactivated.`}
  variant="destructive" confirmLabel="Force mark lost" onConfirm={handleForceMarkLost} />
