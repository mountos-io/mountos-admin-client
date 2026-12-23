<script lang="ts">
  import { goto } from '$app/navigation'
  import { useUsers } from '#lib/core/stores/users.svelte.js'
  import { useAccounts } from '#lib/core/stores/accounts.svelte.js'
  import { useAuth } from '#lib/core/stores/auth.svelte.js'
  import { Button } from '#lib/components/ui/button/index.js'
  import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '#lib/components/ui/card/index.js'
  import Input from '#lib/components/ui/input/input.svelte'
  import Label from '#lib/components/ui/label/label.svelte'
  import { Checkbox } from '#lib/components/ui/checkbox/index.js'
  import { Separator } from '#lib/components/ui/separator/index.js'
  import EmptyState from '#lib/components/shared/EmptyState.svelte'
  import { showSuccessToast, showErrorToast, showWarningToast, handleApiError } from '#lib/core/utils/toast.js'
  import { isUsernameValid, usernameErrorMessage } from '#lib/core/utils/validation.js'
  import LoadError from '#lib/components/shared/LoadError.svelte'
  import { errorText } from '#lib/core/utils/message.js'
  import { fetchLocalLoginEnabled, localAuthApi } from '#lib/core/api/localauth.js'

  const userStore = useUsers()
  const accountStore = useAccounts()
  const auth = useAuth()
  const accountId = $derived(accountStore.selectedAccountId)

  $effect(() => {
    if (!auth.loading && !auth.can('users', 'create')) {
      showErrorToast('Access denied')
      goto('/', { replaceState: true })
    }
  })

  let username = $state('')
  let email = $state('')
  let name = $state('')
  let submitting = $state(false)

  let localLoginEnabled = $state(false)
  let sendPortalInvite = $state(true)
  let portalError = $state('')

  async function loadPortalLogin() {
    portalError = ''
    try {
      localLoginEnabled = await fetchLocalLoginEnabled()
    } catch (err: unknown) {
      portalError = errorText(err, 'Request failed')
    }
  }
  void loadPortalLogin()

  const usernameValid = $derived(isUsernameValid(username))
  const usernameError = $derived(usernameErrorMessage(username))

  async function handleSubmit(e: Event) {
    e.preventDefault()
    if (!usernameValid || !email.trim() || !accountId) return
    submitting = true
    try {
      const trimmedEmail = email.trim()
      const trimmedName = name.trim()
      const added = await userStore.addUser({
        accountId,
        username: username.trim(),
        email: trimmedEmail,
        name: trimmedName || undefined,
      })

      if (localLoginEnabled && sendPortalInvite) {
        try {
          const inviteRes = await localAuthApi.inviteUser({ email: trimmedEmail, name: trimmedName || username.trim(), accountId, appservUserId: added.id })
          if (inviteRes.emailSent) {
            showSuccessToast('User added and portal invite sent')
          } else {
            showSuccessToast('User added')
            showWarningToast('Portal invite created, but the email failed to send', { description: 'Resend it from the user\'s page once email delivery is fixed.' })
          }
        } catch (inviteErr: unknown) {
          showSuccessToast('User added')
          handleApiError(inviteErr, 'User added, but the portal invite could not be created. Resend it from the user\'s page.')
        }
      } else {
        showSuccessToast('User added')
      }
      goto('/users')
    } catch (err: unknown) {
      handleApiError(err, 'Failed to add user')
    } finally {
      submitting = false
    }
  }
</script>

<svelte:head><title>Add User · mountOS Admin</title></svelte:head>

<div class="mx-auto max-w-lg space-y-6">
  <h1 class="sr-only">Add User</h1>
  {#if !accountId}
    <EmptyState title="Select an account" description="Choose an account before adding a user." />
  {:else}
    <Card cornerBrackets>
      <CardHeader>
        <CardTitle>Add User</CardTitle>
        <CardDescription>Add a user to the current account.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onsubmit={handleSubmit} class="space-y-4">
          <div class="space-y-2">
            <Label for="username">Username</Label>
            <Input id="username" bind:value={username} placeholder="Username" maxlength={16} required aria-required="true" autocomplete="username" aria-invalid={!!usernameError || undefined} aria-describedby={usernameError ? 'username-error' : undefined} />
            {#if usernameError}
              <p id="username-error" class="text-destructive text-sm" role="alert">{usernameError}</p>
            {/if}
          </div>
          <div class="space-y-2">
            <Label for="email">Email</Label>
            <Input id="email" type="email" bind:value={email} placeholder="user@example.com" required aria-required="true" autocomplete="email" />
          </div>
          <div class="space-y-2">
            <Label for="name">Display Name</Label>
            <Input id="name" bind:value={name} placeholder="Display name" autocomplete="name" />
          </div>

          {#if localLoginEnabled}
            <Checkbox bind:checked={sendPortalInvite} label="Send a portal sign-in invite to this email" />
          {:else if portalError}
            <LoadError compact message="The check for portal sign-in failed, so no invite can be sent. {portalError}" onRetry={loadPortalLogin} />
          {/if}

          <Separator />

          <div class="flex flex-wrap gap-3 pt-2">
            <Button variant="primary" type="submit" class="cyberpunk-skewed-sm" disabled={submitting || !usernameValid || !email.trim()}>
              {submitting ? 'Adding...' : 'Add User'}
            </Button>
            <Button variant="outline" type="button" onclick={() => goto('/users')}>
              Cancel
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  {/if}
</div>
