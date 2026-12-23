<script lang="ts">
  import { Button } from '#lib/components/ui/button/index.js'
  import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '#lib/components/ui/card/index.js'
  import Input from '#lib/components/ui/input/input.svelte'
  import Label from '#lib/components/ui/label/label.svelte'
  import { takeFocus } from '#lib/core/utils/focus.js'
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert'

  let email = $state('')
  let submitting = $state(false)
  let sent = $state(false)
  let failed = $state(false)

  async function handleSubmit(e: Event) {
    e.preventDefault()
    submitting = true
    failed = false
    try {
      const res = await fetch('/api/auth/local/password/forgot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      })
      sent = res.ok
    } catch {
      sent = false
    } finally {
      failed = !sent
      submitting = false
    }
  }
</script>

<svelte:head><title>Forgot password · mountOS Admin</title></svelte:head>

<main class="flex min-h-dvh items-center justify-center p-4">
  <Card cornerBrackets class="w-full max-w-md">
    <CardHeader>
      <CardTitle level="h1">Forgot password</CardTitle>
      <CardDescription>We’ll email you a reset link if an account exists.</CardDescription>
    </CardHeader>
    <CardContent aria-live="polite">
      {#if sent}
        <p class="text-sm text-muted-foreground outline-none" {@attach takeFocus}>
          If an account exists for that address, a reset link is on its way. Check your inbox.
        </p>
      {:else}
        <form onsubmit={handleSubmit} class="space-y-4">
          {#if failed}
            <!-- One fixed text for every failure, so it does not tell if an account exists. -->
            <div role="alert" class="flex items-start gap-2 rounded-sm border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
              <TriangleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>The reset link was not requested. Try again in a moment.</span>
            </div>
          {/if}
          <div class="space-y-2">
            <Label for="email">Email</Label>
            <Input id="email" type="email" bind:value={email} required autocomplete="email" />
          </div>
          <Button variant="primary" type="submit" class="w-full" disabled={submitting}>
            {submitting ? 'Sending...' : 'Send reset link'}
          </Button>
        </form>
      {/if}
      <div class="mt-4 text-center">
        <a href="/login" class="tap-link text-sm text-muted-foreground underline-offset-4 hover:underline">Back to sign in</a>
      </div>
    </CardContent>
  </Card>
</main>
