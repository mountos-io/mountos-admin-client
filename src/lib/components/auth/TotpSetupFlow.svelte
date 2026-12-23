<script lang="ts">
  import qrcode from 'qrcode-generator'
  import { editFocus, takeFocus } from '#lib/core/utils/focus.js'
  import { errorText } from '#lib/core/utils/message.js'
  import { Button } from '#lib/components/ui/button/index.js'
  import Input from '#lib/components/ui/input/input.svelte'
  import Label from '#lib/components/ui/label/label.svelte'
  import { copyText } from '#lib/core/utils/clipboard.js'
  import { downloadTextFile } from '#lib/core/utils/download.js'
  import { showSuccessToast, showErrorToast } from '#lib/core/utils/toast.js'
  import CopyIcon from '@lucide/svelte/icons/copy'
  import DownloadIcon from '@lucide/svelte/icons/download'
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert'

  interface Props {
    secretBase32: string
    otpauthUri: string
    /** Verifies the 6-digit code against the pending secret and enables it server-side. */
    onVerify: (code: string) => Promise<{ backupCodes: string[]; warning?: string }>
    onComplete: () => void | Promise<void>
    /** True (default) for a mandatory first-time setup; false for voluntary self-service enrollment. */
    required?: boolean
  }
  let { secretBase32, otpauthUri, onVerify, onComplete, required = true }: Props = $props()

  let step = $state<'enter_code' | 'backup_codes'>('enter_code')
  let code = $state('')
  let error = $state('')
  let submitting = $state(false)
  let backupCodes = $state<string[]>([])
  let warning = $state('')

  // Type 0 auto-sizes to the payload; M tolerates a phone camera's usual glare/angle
  // without the QR growing much past the code needed for an otpauth:// URI.
  const qrSvg = $derived.by(() => {
    const qr = qrcode(0, 'M')
    qr.addData(otpauthUri)
    qr.make()
    return qr.createSvgTag({ scalable: true })
  })

  async function copySecret() {
    if (await copyText(secretBase32)) {
      showSuccessToast('Secret key copied')
    } else {
      showErrorToast('Copy failed: clipboard access blocked')
    }
  }

  async function copyBackupCodes() {
    if (await copyText(backupCodes.join('\n'))) {
      showSuccessToast('Backup codes copied')
    } else {
      showErrorToast('Copy failed: clipboard access blocked')
    }
  }

  function downloadBackupCodes() {
    const header = 'mountOS Dashboard backup codes\nEach code can be used once, in place of a 6-digit authenticator code.\n\n'
    downloadTextFile('mountos-dashboard-backup-codes.txt', header + backupCodes.join('\n') + '\n')
  }

  async function handleSubmit(e: Event) {
    e.preventDefault()
    error = ''
    submitting = true
    try {
      const result = await onVerify(code)
      backupCodes = result.backupCodes
      warning = result.warning ?? ''
      step = 'backup_codes'
    } catch (err: unknown) {
      error = errorText(err, 'Invalid code')
    } finally {
      submitting = false
    }
  }
</script>

{#if step === 'enter_code'}
  <form onsubmit={handleSubmit} class="space-y-4" {@attach editFocus()}>
    {#if error}
      <div role="alert" class="flex items-start gap-2 rounded-sm border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
        <TriangleAlert class="mt-0.5 size-4 shrink-0" />
        <span>{error}</span>
      </div>
    {/if}
    <p class="text-sm text-muted-foreground">
      {required ? 'Two-factor authentication is required for this account. ' : ''}Scan this in your
      authenticator app, or enter the key manually, then enter the 6-digit code it shows.
    </p>
    <!-- Fixed white backdrop regardless of theme: a QR code needs strong, stable
         contrast to scan reliably, which dark mode's inverted palette would break.
         --qr-backdrop is the one token that stays oklch(1 0 0) under .dark too. -->
    <div class="flex justify-center rounded-md border bg-qr-backdrop p-4">
      <div
        class="h-56 w-56 [&_svg]:h-full [&_svg]:w-full"
        role="img"
        aria-label="QR code for this account's two-factor secret. Scan it with an authenticator app, or use the key below instead."
      >
        {@html qrSvg}
      </div>
    </div>
    <div class="flex items-center gap-1.5">
      <code class="flex-1 rounded-sm border bg-muted px-2 py-1.5 text-xs break-all">{secretBase32}</code>
      <button
        type="button"
        onclick={copySecret}
        class="inline-flex items-center justify-center min-h-[44px] min-w-[44px] sm:min-h-8 sm:min-w-8 text-muted-foreground hover:text-primary transition-opacity"
        title="Copy"
        aria-label="Copy secret key"
      >
        <CopyIcon class="size-3.5" aria-hidden="true" />
      </button>
    </div>
    <div class="space-y-2">
      <Label for="setup-code">6-digit code</Label>
      <Input
        id="setup-code"
        bind:value={code}
        required
        autocomplete="one-time-code"
        inputmode="numeric"
        pattern="[0-9]*"
        maxlength={6}
        placeholder="123456"
        class="h-14 text-center text-2xl font-mono tracking-[0.3em]"
      />
    </div>
    <Button variant="primary" type="submit" class="w-full" disabled={submitting}>
      {submitting ? 'Verifying...' : 'Enable and continue'}
    </Button>
  </form>
{:else}
  <div class="space-y-4">
    {#if warning}
      <div role="alert" class="flex items-start gap-2 rounded-sm border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
        <TriangleAlert class="mt-0.5 size-4 shrink-0" />
        <span>{warning}</span>
      </div>
    {/if}
    <p class="text-sm text-muted-foreground outline-none" {@attach takeFocus}>
      Store these backup codes somewhere safe. Each one can be used once if you lose access to your
      authenticator app. They will not be shown again.
    </p>
    <ul class="grid grid-cols-2 gap-2 rounded-md border p-3 font-mono text-sm" aria-label="Backup codes">
      {#each backupCodes as bc (bc)}<li>{bc}</li>{/each}
    </ul>
    <div class="flex gap-2">
      <Button variant="outline" class="flex-1 gap-2" onclick={copyBackupCodes}>
        <CopyIcon class="size-4" aria-hidden="true" />
        Copy
      </Button>
      <Button variant="outline" class="flex-1 gap-2" onclick={downloadBackupCodes}>
        <DownloadIcon class="size-4" aria-hidden="true" />
        Download
      </Button>
    </div>
    <Button variant="primary" class="w-full" onclick={onComplete}>Continue</Button>
  </div>
{/if}
