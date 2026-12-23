<script lang="ts">
  import '../app.css';
  import { onMount, type Component } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { appConfig } from '#lib/config/app.js';
  import { authAdapter } from '#lib/config/auth.js';
  import { useAuth } from '#lib/core/stores/auth.svelte.js';
  import { useAccounts } from '#lib/core/stores/accounts.svelte.js';
  import { usePreferences } from '#lib/stores/preferences.svelte.js';
  import { ApiError } from '#lib/core/api/errors.js';
  import { guardFocus } from '#lib/core/utils/focus.js';
  import { NO_ANSWER, sentence } from '#lib/core/utils/message.js';
  import { startSession } from '#lib/core/auth/startsession.js';
  import { TokenAuthAdapter } from '#lib/core/auth/token.js';
  import Shell from '#lib/components/layout/Shell.svelte';
  import { Button } from '#lib/components/ui/button/index.js';
  import { Skeleton } from '#lib/components/ui/skeleton/index.js';

  // Toaster carries the heaviest dep (svelte-sonner) but is idle until a toast
  // fires; load it after mount to keep it out of the layout's critical chunk.
  let Toaster = $state<Component | null>(null)
  onMount(guardFocus)
  onMount(async () => {
    Toaster = (await import('#lib/components/ui/sonner/index.js')).Toaster as Component
  })

  const auth = useAuth()
  const accountStore = useAccounts()
  const prefs = usePreferences()

  // Routes rendered without the auth gate or app shell: /login, plus internal
  // tools and native-login flows that must be reachable before sign-in.
  const CHROMELESS_ROUTES = new Set(['/login', '/tools/generate-login-token', '/invite/accept', '/password/forgot', '/password/reset'])

  let { children } = $props()
  let exchanging = $state(false)
  // The server text of a failed exchange. retry is set when the server or the network failed, not the token.
  let exchangeError = $state<{ message: string; retry: boolean } | null>(null)
  let retrying = $state(false)
  let progress = $state(0)
  let bootDone = false
  let bootFailed = $state(false) // the service gave no account list
  let attemptedToken: string | null = null
  let networkRetryUsed = false

  async function exchangeToken(providerToken: string) {
    exchanging = true
    progress = 20
    try {
      const res = await fetch('/api/auth/exchange', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: providerToken }),
        credentials: 'same-origin',
      })
      progress = 60
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        exchangeError = {
          message: data && typeof data.message === 'string' && data.message || 'Authentication failed',
          retry: res.status >= 500 || res.status === 429,
        }
        return
      }
      progress = 80
      startSession({ token: data.token, refreshToken: data.refreshToken })
      progress = 100
    } catch {
      if (!networkRetryUsed) {
        networkRetryUsed = true
        attemptedToken = null
      } else {
        exchangeError = { message: NO_ANSWER, retry: true }
      }
    } finally {
      exchanging = false
    }
  }

  async function retryExchange() {
    if (attemptedToken !== null && !exchanging) await exchangeToken(attemptedToken)
  }

  // The new address comes first. This screen stays until then, so the token page does not show again.
  async function backToLogin() {
    await goto('/login')
    exchangeError = null
  }

  async function retryBootstrap() {
    if (retrying) return
    retrying = true
    await bootstrap()
    retrying = false
  }

  async function bootstrap() {
    if (bootDone) return
    bootDone = true
    try {
      await auth.init()
      if (!auth.authenticated) { bootDone = false; bootFailed = false; return }
      if (auth.isUserRole) {
        bootFailed = false
        const account = authAdapter instanceof TokenAuthAdapter ? authAdapter.getBootstrapAccount() : null;
        if (account) {
          accountStore.setFixedAccount(account)
        } else {
          console.warn('User role: no bootstrap account available')
        }
        return
      }
      await accountStore.fetchAccounts()
      bootFailed = false
      const accounts = accountStore.accounts
      if (accounts.length === 0) {
        goto('/accounts/create', { replaceState: true })
        return
      }
      const defaultAcct = prefs.defaultAccountId !== null
        ? accounts.find((a) => a.id === prefs.defaultAccountId)
        : undefined;
      accountStore.selectAccount((defaultAcct ?? accounts[0]).id);
    } catch(e) {
      bootDone = false;
      bootFailed = !(e instanceof ApiError) || e.status >= 500;
      console.warn('Bootstrap failed:', e);
    }
  }

  $effect(() => {
    if (CHROMELESS_ROUTES.has(page.url.pathname) || exchanging) return;

    const providerToken = page.url.searchParams.get('token');
    if (providerToken) {
      if (attemptedToken === providerToken) return
      attemptedToken = providerToken
      exchangeToken(providerToken)
      return
    }

    bootstrap()
  })
</script>

<svelte:head>
  <!-- A page sets its own title. This one names the screens of the sign-in gate. -->
  <title>mountOS Admin</title>
  <link rel="icon" href={appConfig.faviconUrl} />
</svelte:head>

{#if exchanging && !exchangeError}
  <main class="flex min-h-dvh items-center justify-center p-4">
    <div class="w-80 text-center" role="status">
      <svg class="mx-auto h-10 w-10 animate-spin text-primary" aria-hidden="true" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
        <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
        <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>
      </svg>
      <p class="mt-4 text-sm text-muted-foreground">Authenticating...</p>
      <div class="mt-4 h-1.5 w-full rounded-sm bg-muted overflow-hidden">
        <div
          class="h-1.5 rounded-sm bg-primary transition-transform duration-300 origin-left"
          style="transform: scaleX({progress / 100})"
        ></div>
      </div>
    </div>
  </main>
{:else if exchangeError}
  <main class="flex min-h-dvh items-center justify-center p-4">
    <div class="text-center" role="alert">
      <h1 class="text-2xl font-bold text-destructive">Sign-in failed</h1>
      <p class="mt-2 wrap-anywhere">{sentence(exchangeError.message)}</p>
      <p class="mt-2 text-muted-foreground">Please try again or contact your administrator.</p>
      <div class="mt-4 flex flex-wrap justify-center gap-3">
        {#if exchangeError.retry}
          <Button variant="primary" onclick={retryExchange} disabled={exchanging}>
            {exchanging ? 'Trying again...' : 'Try again'}
          </Button>
        {/if}
        <Button variant={exchangeError.retry ? 'outline' : 'primary'} onclick={backToLogin} disabled={exchanging}>
          Back to login
        </Button>
      </div>
    </div>
  </main>
{:else if CHROMELESS_ROUTES.has(page.url.pathname)}
  {#if children}
    {@render children()}
  {/if}
{:else if retrying || auth.unavailable || bootFailed}
  <main class="flex min-h-dvh items-center justify-center p-4">
    <div class="text-center" role="alert">
      <h1 class="text-2xl font-bold">Service is not available</h1>
      <p class="mt-2 text-muted-foreground">The dashboard cannot load your session. Please try again in a moment.</p>
      <Button variant="primary" class="mt-4" onclick={retryBootstrap} disabled={retrying}>
        {retrying ? 'Trying again...' : 'Try again'}
      </Button>
    </div>
  </main>
{:else if auth.loading}
  <main class="flex min-h-dvh items-center justify-center" aria-busy="true" aria-label="Authenticating">
    <div class="w-full max-w-sm space-y-3 px-6">
      <Skeleton class="h-8 w-2/3 mx-auto" />
      <Skeleton class="h-4 w-full" />
      <Skeleton class="h-4 w-5/6" />
    </div>
  </main>
{:else if !auth.authenticated}
  <main class="flex min-h-dvh items-center justify-center p-4">
    <div class="text-center">
      <h1 class="text-2xl font-bold">Sign in required</h1>
      <p class="mt-2 text-muted-foreground">Please sign in to continue.</p>
      <Button variant="primary" class="mt-4" onclick={() => auth.signIn()}>
        Sign in
      </Button>
    </div>
  </main>
{:else}
  <Shell>
    {#if children}{@render children()}{/if}
  </Shell>
{/if}
{#if Toaster}<Toaster />{/if}
