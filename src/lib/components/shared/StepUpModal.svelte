<script lang="ts">
  import * as Dialog from '#lib/components/ui/dialog/index.js'
  import { Button } from '#lib/components/ui/button/index.js'
  import { Input } from '#lib/components/ui/input/index.js'
  import Label from '#lib/components/ui/label/label.svelte'
  import { useStepUp, type StepUpRequest } from '#lib/core/stores/stepup.svelte.js'
  import { useWebAuthn } from '#lib/core/stores/webauthn.svelte.js'
  import { useAuth } from '#lib/core/stores/auth.svelte.js'
  import Shield from '@lucide/svelte/icons/shield'
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert'

  const stepUp = useStepUp()
  const webauthn = useWebAuthn()
  const auth = useAuth()

  let authenticating = $state(false)
  let error = $state('')
  let code = $state('')
  let handledRequest: StepUpRequest | null = null

  const request = $derived(stepUp.request)
  const adding = $derived(request?.mode === 'add-passkey' ? request : null)

  $effect(() => {
    const req = stepUp.request
    if (!req || req === handledRequest) return
    handledRequest = req
    error = ''
    code = ''
    authenticating = false
    if (req.mode === 'authenticate') authenticate()
  })

  async function authenticate() {
    const req = stepUp.request
    if (!req) return
    authenticating = true
    error = ''
    try {
      const token = await webauthn.authenticate(req.mode === 'add-passkey' ? 'register' : undefined)
      if (stepUp.request !== req) return
      if (req.mode === 'add-passkey') stepUp.completeProof({ token })
      else stepUp.complete(token)
    } catch (e: unknown) {
      if (stepUp.request !== req) return
      error = e instanceof Error ? e.message : 'Verification failed'
    } finally {
      authenticating = false
    }
  }

  function submitCode(e: Event) {
    e.preventDefault()
    if (code.trim()) stepUp.completeProof({ code: code.trim() })
  }

  function signInAgain() {
    stepUp.cancel()
    auth.signOut()
  }

  function handleOpenChange(v: boolean) {
    if (!v && !authenticating) stepUp.cancel()
  }
</script>

<Dialog.Root open={request !== null} onOpenChange={handleOpenChange}>
  <Dialog.Content
    class="sm:max-w-md"
    showCloseButton={!authenticating}
    onEscapeKeydown={(e) => { if (authenticating) e.preventDefault() }}
    onInteractOutside={(e) => { if (authenticating) e.preventDefault() }}
  >
    <Dialog.Header>
      <Dialog.Title>Security Verification</Dialog.Title>
      <Dialog.Description>
        {adding ? adding.message : 'Touch your security key to verify this operation.'}
      </Dialog.Description>
    </Dialog.Header>

    <div class="flex flex-col items-center gap-4 py-6">
      <Shield class="h-10 w-10 text-muted-foreground" />
      {#if authenticating}
        <p class="text-sm text-muted-foreground">Waiting for security key...</p>
      {:else}
        {#if error}
          <div role="alert" class="flex w-full items-start gap-2 rounded-sm border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
            <TriangleAlert class="mt-0.5 size-4 shrink-0" />
            <span>{error}</span>
          </div>
        {/if}
        {#if adding}
          <Button variant="primary" size="sm" onclick={authenticate}>Use an existing passkey</Button>
          {#if adding.codeAllowed}
            <form onsubmit={submitCode} class="w-full space-y-2">
              <Label for="passkey-proof-code">Authenticator or backup code</Label>
              <div class="flex gap-2">
                <Input id="passkey-proof-code" bind:value={code} autocomplete="one-time-code" placeholder="123456" class="font-mono" />
                <Button type="submit" variant="outline" disabled={!code.trim()}>Confirm</Button>
              </div>
            </form>
          {/if}
          {#if adding.signInAllowed}
            <p class="text-sm text-muted-foreground">
              You can also sign in again and add the passkey in the 5 minutes after it.
            </p>
            <Button variant="outline" size="sm" onclick={signInAgain}>Sign in again</Button>
          {/if}
        {:else if error}
          <Button variant="outline" size="sm" onclick={authenticate}>Retry</Button>
        {/if}
      {/if}
    </div>

    <Dialog.Footer>
      <Button variant="outline" onclick={() => stepUp.cancel()} disabled={authenticating}>Cancel</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
