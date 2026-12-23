<script lang="ts">
  import * as Dialog from '#lib/components/ui/dialog/index.js'
  import { Button } from '#lib/components/ui/button/index.js'
  import { handleApiError } from '#lib/core/utils/toast.js'
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert'

  let { open = $bindable(false), clusterName, onConfirm }: {
    open?: boolean
    clusterName: string
    onConfirm: () => Promise<void>
  } = $props()

  let loading = $state(false)

  async function handleConfirm() {
    loading = true
    try {
      await onConfirm()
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
</script>

<Dialog.Root alert bind:open onOpenChange={(v) => { if (!v) { loading = false } }}>
  <Dialog.Content class="cyberpunk-skewed sm:max-w-md p-0 gap-0 border-none" showCloseButton={false}>
    <div class="cyberpunk-skewed-inner flex flex-col gap-4">
      <div class="flex items-start gap-4">
        <div class="flex h-10 w-10 shrink-0 items-center justify-center text-destructive">
          <TriangleAlert class="h-6 w-6" />
        </div>
        <div class="flex min-w-0 flex-col gap-1.5 pt-0.5">
          <Dialog.Title class="text-base font-semibold tracking-tight">Deactivate cluster</Dialog.Title>
          <Dialog.Description class="text-base text-muted-foreground leading-relaxed">
            Deactivate "{clusterName}"?
          </Dialog.Description>
        </div>
      </div>

      <div role="alert" class="rounded-sm border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-base text-destructive">
        Instances grouped here will lose their cluster binding. Volumes assigned to this cluster must be moved first.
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
