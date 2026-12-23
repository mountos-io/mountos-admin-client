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

{#if sessionEnded}
  <div role="status" class="fixed inset-x-4 top-6 mx-auto max-w-md rounded-sm border bg-card px-3 py-2.5 text-sm">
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
