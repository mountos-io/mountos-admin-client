<script lang="ts">
  import { onMount } from 'svelte'
  import LoginPage from '#provider/pages/login.svelte'
  import LocalLoginForm from '#lib/components/auth/LocalLoginForm.svelte'
  import LoadError from '#lib/components/shared/LoadError.svelte'
  import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '#lib/components/ui/card/index.js'
  import { Skeleton } from '#lib/components/ui/skeleton/index.js'
  import { errorText } from '#lib/core/utils/message.js'
  import { fetchLocalLoginEnabled } from '#lib/core/api/localauth.js'
  import { takeSessionEnded } from '#lib/core/auth/sessionended.js'

  let localEnabled = $state<boolean | null>(null)
  let error = $state('')
  let sessionEnded = $state(false)

  async function load() {
    error = ''
    try {
      localEnabled = await fetchLocalLoginEnabled()
    } catch (e) {
      error = errorText(e, 'The sign-in page did not load.')
    }
  }

  onMount(() => {
    sessionEnded = takeSessionEnded()
    void load()
  })
</script>
<svelte:head><title>Sign in · mountOS Admin</title></svelte:head>

<div class="flex min-h-dvh flex-col">
  {#if sessionEnded}
    <div role="status" class="mx-4 mt-6 rounded-sm border bg-card px-3 py-2.5 text-sm sm:mx-auto sm:w-full sm:max-w-md">
      Your session ended. Sign in again to continue.
    </div>
  {/if}
  {#if localEnabled}
    <LocalLoginForm />
  {:else if localEnabled === false}
    <LoginPage />
  {:else}
    <main tabindex="-1" class="flex flex-1 items-center justify-center p-4 outline-none" aria-busy={!error}>
      <Card cornerBrackets class="w-full max-w-md">
        <CardHeader>
          <CardTitle level="h1">Sign in</CardTitle>
          <CardDescription>mountOS Dashboard</CardDescription>
        </CardHeader>
        <CardContent>
          {#if error}
            <LoadError message={error} onRetry={load} />
          {:else}
            <div class="space-y-4" role="status" aria-label="Loading the sign-in form">
              <Skeleton class="h-16 w-full" />
              <Skeleton class="h-16 w-full" />
              <Skeleton class="h-10 w-full" />
            </div>
          {/if}
        </CardContent>
      </Card>
    </main>
  {/if}
</div>
