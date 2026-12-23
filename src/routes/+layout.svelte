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
  import { TokenAuthAdapter } from '#lib/core/auth/token.js';
  import Shell from '#lib/components/layout/Shell.svelte';
  import { Skeleton } from '#lib/components/ui/skeleton/index.js';

  // Toaster carries the heaviest dep (svelte-sonner) but is idle until a toast
  // fires; load it after mount to keep it out of the layout's critical chunk.
  let Toaster = $state<Component | null>(null)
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
  let exchangeError = $state('')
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
        exchangeError = data && typeof data.message === 'string' && data.message || 'Authentication failed';
        return;
      }
      progress = 80
      if (authAdapter instanceof TokenAuthAdapter) {
        authAdapter.storeTokens(data.token, data.refreshToken)
      }
      progress = 100
      await goto('/', { replaceState: true })
      await auth.init()
    } catch {
      if (!networkRetryUsed) {
        networkRetryUsed = true
        attemptedToken = null
        exchangeError = ''
      } else {
        exchangeError = 'Authentication failed'
      }
    } finally {
      exchanging = false
    }
  }

  async function bootstrap() {
    if (bootDone) return
    bootDone = true
    try {
      await auth.init()
      if (!auth.authenticated) { bootDone = false; return }
      if (auth.isUserRole) {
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
  <link rel="icon" href={appConfig.faviconUrl} />
</svelte:head>

{#if exchanging}
  <div class="flex h-screen items-center justify-center">
    <div class="w-80 text-center">
      <svg class="mx-auto h-10 w-10 animate-spin text-primary" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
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
  </div>
{:else if exchangeError}
  <div class="flex h-screen items-center justify-center">
    <div class="text-center">
      <h1 class="text-2xl font-bold text-destructive">{exchangeError}</h1>
      <p class="mt-2 text-muted-foreground">Please try again or contact your administrator.</p>
      <button type="button" class="mt-4 rounded-md bg-primary px-4 py-2 text-primary-foreground" onclick={() => goto('/login')}>
        Back to login
      </button>
    </div>
  </div>
{:else if CHROMELESS_ROUTES.has(page.url.pathname)}
  {#if children}
    {@render children()}
  {/if}
{:else if auth.loading}
  <div class="flex h-screen items-center justify-center" role="status" aria-busy="true" aria-label="Authenticating">
    <div class="w-full max-w-sm space-y-3 px-6">
      <Skeleton class="h-8 w-2/3 mx-auto" />
      <Skeleton class="h-4 w-full" />
      <Skeleton class="h-4 w-5/6" />
    </div>
  </div>
{:else if auth.unavailable || bootFailed}
  <div class="flex h-screen items-center justify-center" role="alert">
    <div class="text-center">
      <h1 class="text-2xl font-bold">Service is not available</h1>
      <p class="mt-2 text-muted-foreground">The dashboard cannot load your session. Please try again in a moment.</p>
      <button type="button" class="mt-4 rounded-md bg-primary px-4 py-2 text-primary-foreground" onclick={bootstrap}>
        Try again
      </button>
    </div>
  </div>
{:else if !auth.authenticated}
  <div class="flex h-screen items-center justify-center">
    <div class="text-center">
      <h1 class="text-2xl font-bold">Sign in required</h1>
      <p class="mt-2 text-muted-foreground">Please sign in to continue.</p>
      <button type="button" class="mt-4 rounded-md bg-primary px-4 py-2 text-primary-foreground" onclick={() => auth.signIn()}>
        Sign in
      </button>
    </div>
  </div>
{:else}
  <Shell>
    {#if children}{@render children()}{/if}
  </Shell>
{/if}
{#if Toaster}<Toaster />{/if}
