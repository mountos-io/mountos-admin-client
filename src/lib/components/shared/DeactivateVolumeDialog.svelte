<script lang="ts">
  import * as Dialog from '#lib/components/ui/dialog/index.js'
  import { Button } from '#lib/components/ui/button/index.js'
  import { Checkbox } from '#lib/components/ui/checkbox/index.js'
  import { handleApiError } from '#lib/core/utils/toast.js'
  import { cleanupNotes } from '#lib/core/utils/volumeCleanup.js'
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert'

  let { open = $bindable(false), volumeName, graceDays, encryption, volumeType, onConfirm }: {
    open?: boolean
    volumeName: string
    graceDays: number
    encryption: boolean
    volumeType?: string
    onConfirm: (opts: { isCleanupMetaEnabled: boolean; isCleanupStorageEnabled: boolean; isCleanupVaultEnabled: boolean }) => Promise<void>
  } = $props()

  let loading = $state(false)
  let cleanupMeta = $state(true)
  let cleanupStorage = $state(true)
  let cleanupVault = $state(true)
  const notes = $derived(
    cleanupNotes({ meta: cleanupMeta, storage: cleanupStorage, vault: cleanupVault }, { graceDays, encryption, volumeType })
  )

  async function handleConfirm() {
    loading = true
    try {
      await onConfirm({ isCleanupMetaEnabled: cleanupMeta, isCleanupStorageEnabled: cleanupMeta && cleanupStorage, isCleanupVaultEnabled: cleanupVault })
      open = false
    } catch (e: unknown) {
      handleApiError(e, 'Deactivation failed')
    } finally {
      loading = false
    }
  }

  function handleClose() {
    open = false
    loading = false
  }

  function reset() {
    cleanupMeta = true
    cleanupStorage = true
    cleanupVault = true
  }
</script>

<Dialog.Root alert bind:open onOpenChange={(v) => { if (!v) { loading = false } else { reset() } }}>
  <Dialog.Content class="cyberpunk-skewed sm:max-w-md p-0 gap-0 border-none" showCloseButton={false}>
    <div class="cyberpunk-skewed-inner flex flex-col gap-4">
      <div class="flex items-start gap-4">
        <div class="flex h-10 w-10 shrink-0 items-center justify-center text-destructive">
          <TriangleAlert class="h-6 w-6" />
        </div>
        <div class="flex min-w-0 flex-col gap-1.5 pt-0.5">
          <Dialog.Title class="text-base font-semibold tracking-tight">Deactivate Volume</Dialog.Title>
          <Dialog.Description class="text-sm text-muted-foreground leading-relaxed">
            Deactivate "{volumeName}"?
          </Dialog.Description>
        </div>
      </div>

      <fieldset class="flex flex-col gap-3 border-none p-0 m-0">
        <legend class="text-sm font-medium">Cleanup options</legend>
        <Checkbox bind:checked={cleanupMeta} label="Remove metadata" disabled={loading} />
        <Checkbox
          bind:checked={() => cleanupMeta && cleanupStorage, (v) => (cleanupStorage = v)}
          label="Delete stored data"
          disabled={loading || !cleanupMeta}
          aria-describedby="deactivate-storage-hint"
        />
        <p id="deactivate-storage-hint" class="px-1 text-xs text-muted-foreground">
          {volumeType === 'vm_disk'
            ? 'A VM disk volume deletes its metadata and stored data together. If one stays, both stay.'
            : 'Stored data can be deleted only together with its metadata.'}
        </p>
        <Checkbox bind:checked={cleanupVault} label="Purge vault secrets" disabled={loading} />
      </fieldset>

      <div role="status" class="flex flex-col gap-1.5 rounded-sm border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
        {#each notes as note (note)}
          <p>{note}</p>
        {/each}
      </div>

      <div class="pt-2">
        <div class="flex flex-wrap-reverse justify-end gap-2">
          <Button variant="outline" class="cyberpunk-skewed-sm" onclick={handleClose} disabled={loading}>Cancel</Button>
          <Button variant="primary" class="cyberpunk-skewed-sm" disabled={loading} onclick={handleConfirm}>
            {loading ? 'Processing...' : 'Deactivate'}
          </Button>
        </div>
      </div>
    </div>
  </Dialog.Content>
</Dialog.Root>
