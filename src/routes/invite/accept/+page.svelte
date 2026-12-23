<script lang="ts">
  import { page } from '$app/state';
  import { startSession } from '#lib/core/auth/startsession.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '#lib/components/ui/card/index.js';
  import { SecretInput } from '#lib/components/ui/input/index.js';
  import Label from '#lib/components/ui/label/label.svelte';
  import TotpSetupFlow from '#lib/components/auth/TotpSetupFlow.svelte';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import { errorText } from '#lib/core/utils/message.js';
  import { fetchMinPasswordLength, DEFAULT_MIN_PASSWORD_LENGTH } from '#lib/core/api/localauth.js';

  const token = page.url.searchParams.get('token') ?? '';

  type Step = 'set_password' | 'totp_setup';

  let step = $state<Step>('set_password');
  let password = $state('');
  let error = $state('');
  let submitting = $state(false);
  let minPasswordLength = $state(DEFAULT_MIN_PASSWORD_LENGTH);

  fetchMinPasswordLength().then((v) => {
    minPasswordLength = v;
  });

  let setupToken = $state('');
  let secretBase32 = $state('');
  let otpauthUri = $state('');

  async function handleSubmit(e: Event) {
    e.preventDefault()
    error = ''
    submitting = true
    try {
      const res = await fetch('/api/auth/local/invite/accept', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
        credentials: 'same-origin',
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.message || 'Could not accept invite')
      if (data.status === 'totp_setup_required') {
        setupToken = data.setupToken
        secretBase32 = data.secretBase32
        otpauthUri = data.otpauthUri
        step = 'totp_setup'
      } else {
        startSession()
      }
    } catch (err: unknown) {
      error = errorText(err, 'Could not accept invite')
    } finally {
      submitting = false
    }
  }
</script>

<svelte:head><title>Accept invite · mountOS Admin</title></svelte:head>

<main class="flex min-h-dvh items-center justify-center p-4">
  <div class="w-full max-w-md space-y-3">
    {#if error}
      <div role="alert" class="flex items-start gap-2 rounded-sm border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
        <TriangleAlert class="mt-0.5 size-4 shrink-0" />
        <span>{error}</span>
      </div>
    {/if}
    <Card cornerBrackets class="w-full">
      <CardHeader>
        <CardTitle level="h1">Welcome to mountOS Dashboard</CardTitle>
        <CardDescription>
          {#if step === 'set_password'}Set a password to activate your account.{:else}Two-factor setup required for this account.{/if}
        </CardDescription>
      </CardHeader>
      <CardContent aria-live="polite">
        {#if !token}
          <div role="alert" class="flex items-start gap-2 rounded-sm border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
            <TriangleAlert class="mt-0.5 size-4 shrink-0" />
            <span>Missing or invalid invite link.</span>
          </div>
        {:else if step === 'set_password'}
          <form onsubmit={handleSubmit} class="space-y-4">
            <div class="space-y-2">
              <Label for="password">Password</Label>
              <SecretInput id="password" bind:value={password} required autocomplete="new-password" minlength={minPasswordLength} />
              <p class="text-xs text-muted-foreground">At least {minPasswordLength} characters.</p>
            </div>
            <Button variant="primary" type="submit" class="w-full" disabled={submitting}>
              {submitting ? 'Activating...' : 'Activate account'}
            </Button>
          </form>
        {:else}
          <TotpSetupFlow
            secretBase32={secretBase32}
            otpauthUri={otpauthUri}
            onVerify={async (code) => {
              const res = await fetch('/api/auth/local/totp/setup/verify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ setupToken, code }),
                credentials: 'same-origin',
              })
              const result = await res.json().catch(() => ({}))
              if (!res.ok) throw new Error(result.message || 'Invalid code')
              return result
            }}
            onComplete={() => startSession()}
          />
        {/if}
      </CardContent>
    </Card>
  </div>
</main>
