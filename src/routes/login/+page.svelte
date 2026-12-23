<script lang="ts">
  import { onMount } from 'svelte'
  import LoginPage from '#provider/pages/login.svelte'
  import LocalLoginForm from '#lib/components/auth/LocalLoginForm.svelte'
  import { fetchLocalLoginEnabled } from '#lib/core/api/localauth.js'
  import { takeSessionEnded } from '#lib/core/auth/sessionended.js'

  let checked = $state(false)
  let localEnabled = $state(false)
  let sessionEnded = $state(false)

  onMount(async () => {
    sessionEnded = takeSessionEnded()
    localEnabled = await fetchLocalLoginEnabled()
    checked = true
  })
</script>
<svelte:head><title>Sign in · mountOS Admin</title></svelte:head>

<div class="flex min-h-dvh flex-col">
  {#if sessionEnded}
    <div role="status" class="mx-4 mt-6 rounded-sm border bg-card px-3 py-2.5 text-sm sm:mx-auto sm:w-full sm:max-w-md">
      Your session ended. Sign in again to continue.
    </div>
  {/if}
  {#if checked}
    {#if localEnabled}
      <LocalLoginForm />
    {:else}
      <LoginPage />
    {/if}
  {/if}
</div>
