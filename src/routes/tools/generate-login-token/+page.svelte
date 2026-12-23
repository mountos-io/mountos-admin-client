<script lang="ts">
  import { parseSigningKey, signJwt } from '#lib/core/auth/jwt-keys.js'
  import { ROLE } from '#lib/core/auth/adapter.js'
  import { Button } from '#lib/components/ui/button/index.js'
  import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '#lib/components/ui/card/index.js'
  import Input from '#lib/components/ui/input/input.svelte'
  import SecretInput from '#lib/components/ui/input/secret-input.svelte'
  import Label from '#lib/components/ui/label/label.svelte'
  import { Select } from '#lib/components/ui/select/index.js'
  import { copyText } from '#lib/core/utils/clipboard.js'
  import { showSuccessToast, showErrorToast } from '#lib/core/utils/toast.js'
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert'
  import ExternalLink from '@lucide/svelte/icons/external-link'
  import RefreshCw from '@lucide/svelte/icons/refresh-cw'
  import Copy from '@lucide/svelte/icons/copy'
  import Check from '@lucide/svelte/icons/check'

  // Mirrors gen/test-token.ts so the URL this page produces matches
  // `make generate-test-token`: a provider JWT valid for 60s, audience
  // mountos/dashboard, signed locally with the key text.
  const AUDIENCE = 'mountos/dashboard'
  const EXPIRES_IN_SECONDS = 60

  const roleOptions = [
    { value: ROLE.superadmin, label: 'superadmin' },
    { value: ROLE.l1admin, label: 'l1admin' },
    { value: ROLE.l2admin, label: 'l2admin' },
    { value: ROLE.user, label: 'user' },
  ]

  let sub = $state('test-user')
  let name = $state('Test User')
  let email = $state('test@localhost')
  let role = $state<string>(ROLE.superadmin)
  let username = $state('')
  let accountId = $state('1')
  let signingKey = $state('')

  let generatedUrl = $state('')
  let error = $state('')
  let generating = $state(false)
  let copied = $state(false)

  const isUserRole = $derived(role === ROLE.user)

  // Switching away from role=user must erase username/accountId, not just hide
  // them: a stale value in state can otherwise ride into a later token if the
  // exclusion guard in generate() is ever changed or bypassed.
  $effect(() => {
    if (!isUserRole) {
      username = ''
      accountId = ''
    }
  })

  // account_id rides the JWT as a decimal string but the session layer reads it
  // back with Number(), so a non-numeric value silently becomes NaN and a value
  // above MAX_SAFE_INTEGER silently loses precision. Reject both here.
  const accountIdFormatError = $derived.by(() => {
    const raw = accountId.trim()
    if (!isUserRole || !raw) return ''
    if (!/^\d+$/.test(raw)) return 'Account ID must be a whole number (digits only, no fractions)'
    if (Number(raw) < 1) return 'Account ID must be at least 1'
    if (Number(raw) > Number.MAX_SAFE_INTEGER) return `Account ID must be at most ${Number.MAX_SAFE_INTEGER}`
    return ''
  })
  const accountIdError = $derived(
    accountIdFormatError || (isUserRole && !accountId.trim() ? 'role=user requires an account id' : ''),
  )
  const usernameError = $derived(isUserRole && !username.trim() ? 'role=user requires a username' : '')
  const canGenerate = $derived(!!signingKey.trim() && !accountIdError && !usernameError)

  async function generate() {
    error = ''
    generating = true
    try {
      if (!signingKey.trim()) throw new Error('Signing key is required')
      if (usernameError) throw new Error(usernameError)
      if (accountIdError) throw new Error(accountIdError)

      const key = await parseSigningKey('Signing key', signingKey)

      // username/account_id belong to role=user, and only that role exposes the
      // fields, so a leftover value never rides along in an admin-role token.
      const claims: Record<string, string> = { name, email, role }
      if (isUserRole) {
        claims.username = username.trim()
        claims.account_id = accountId.trim()
      }

      const token = await signJwt(key, claims, {
        subject: sub.trim() || 'test-user',
        audience: AUDIENCE,
        ttlSeconds: EXPIRES_IN_SECONDS,
      })

      // Sign in against this page's own origin, whatever host it is served from.
      const url = new URL(window.location.origin)
      url.searchParams.set('token', token)
      generatedUrl = url.toString()
    } catch (e) {
      generatedUrl = ''
      error = e instanceof Error ? e.message : 'Failed to generate token'
    } finally {
      generating = false
    }
  }

  function openUrl() {
    if (generatedUrl) window.open(generatedUrl, '_blank', 'noopener')
  }

  async function copyUrl() {
    if (!generatedUrl) return
    if (await copyText(generatedUrl)) {
      copied = true
      showSuccessToast('Login URL copied')
      setTimeout(() => (copied = false), 1500)
    } else {
      showErrorToast('Copy failed')
    }
  }
</script>

<svelte:head>
  <title>Login-Token Generator (internal) · mountOS Admin</title>
</svelte:head>

<main class="min-h-dvh w-full bg-background text-foreground">
  <div class="mx-auto max-w-2xl px-4 py-8 space-y-6">
    <div class="rounded-sm border-2 border-warning/60 bg-warning/10">
      <div class="flex items-start gap-3 px-5 py-4">
        <TriangleAlert class="size-7 shrink-0 text-warning" aria-hidden="true" />
        <div class="min-w-0">
          <h1 class="wrap-anywhere text-lg font-bold uppercase tracking-wide text-warning">Internal · Test Login-Token Generator</h1>
          <p class="mt-1 text-sm text-muted-foreground">
            Signs a short-lived provider JWT in your browser and builds a login URL for this origin.
            Not linked from the app. For internal test only.
          </p>
        </div>
      </div>
    </div>

    <Card>
      <CardHeader>
        <CardTitle>Token details</CardTitle>
        <CardDescription>Same claims as <code class="text-xs">make generate-test-token</code>.</CardDescription>
      </CardHeader>
      <CardContent class="space-y-4">
        {#if error}
          <div role="alert" class="flex items-start gap-2 rounded-sm border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
            <TriangleAlert class="mt-0.5 size-4 shrink-0" />
            <span>{error}</span>
          </div>
        {/if}
        <div class="space-y-2">
          <Label for="signingKey">Signing key</Label>
          <SecretInput id="signingKey" bind:value={signingKey} placeholder="mldsa44:BASE64_SEED" autocomplete="off" spellcheck={false} />
          <p class="text-xs text-muted-foreground">
            Provider to dashboard signing key (ML-DSA-44, "mldsa44:" followed by the base64 seed). Same value as <code class="wrap-anywhere">PROVIDER2DASHBOARD_SIGNING_KEY</code>.
            Stays in this tab; never sent anywhere.
          </p>
        </div>

        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div class="space-y-2">
            <Label for="sub">Subject (sub)</Label>
            <Input id="sub" bind:value={sub} placeholder="test-user" autocomplete="off" />
          </div>
          <div class="space-y-2">
            <Label for="role" id="role-label">Role</Label>
            <Select id="role" options={roleOptions} bind:value={role} ariaLabelledby="role-label" />
          </div>
          <div class="space-y-2">
            <Label for="name">Name</Label>
            <Input id="name" bind:value={name} placeholder="Test User" autocomplete="off" />
          </div>
          <div class="space-y-2">
            <Label for="email">Email</Label>
            <Input id="email" bind:value={email} placeholder="test@localhost" autocomplete="off" />
          </div>
          {#if isUserRole}
            <div class="space-y-2">
              <Label for="username">Username</Label>
              <Input id="username" bind:value={username} placeholder="required for role=user" autocomplete="off" aria-required="true" />
            </div>
            <div class="space-y-2">
              <Label for="accountId">Account ID</Label>
              <Input id="accountId" bind:value={accountId} placeholder="1" autocomplete="off"
                inputmode="numeric" pattern="[0-9]*" min={1} step={1} aria-required="true"
                aria-invalid={accountIdFormatError ? 'true' : undefined}
                aria-describedby={accountIdFormatError ? 'accountId-error' : undefined} />
              {#if accountIdFormatError}
                <p id="accountId-error" class="text-xs text-destructive" role="alert">{accountIdFormatError}</p>
              {/if}
            </div>
          {/if}
        </div>

        <div class="flex flex-wrap pt-1">
          <Button variant="primary" class="cyberpunk-skewed-sm" onclick={generate} disabled={generating || !canGenerate}>
            {generating ? 'Generating…' : generatedUrl ? 'Regenerate' : 'Generate login URL'}
          </Button>
        </div>
      </CardContent>
    </Card>

    {#if generatedUrl}
      <Card>
        <CardHeader>
          <CardTitle>Login URL</CardTitle>
          <CardDescription>Token expires 60 seconds after generation. Regenerate if it lapses.</CardDescription>
        </CardHeader>
        <CardContent class="space-y-4">
          <div class="rounded-sm border border-border bg-muted/40 px-3 py-2 font-mono text-xs break-all select-all">
            {generatedUrl}
          </div>
          <div class="flex flex-wrap gap-3">
            <Button variant="primary" class="cyberpunk-skewed-sm" onclick={openUrl}>
              <ExternalLink class="size-4" aria-hidden="true" /> Open
            </Button>
            <Button variant="outline" onclick={copyUrl}>
              {#if copied}<Check class="size-4" aria-hidden="true" />{:else}<Copy class="size-4" aria-hidden="true" />{/if}
              {copied ? 'Copied' : 'Copy'}
            </Button>
            <Button variant="outline" onclick={generate} disabled={generating}>
              <RefreshCw class="size-4" aria-hidden="true" /> Regenerate
            </Button>
          </div>
        </CardContent>
      </Card>
    {/if}
  </div>
</main>
