<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { useUsers } from '#lib/core/stores/users.svelte.js';
  import { useAuth } from '#lib/core/stores/auth.svelte.js';
  import { ROLE, isAdmin } from '#lib/core/auth/adapter.js';
  import { Card, CardHeader, CardTitle, CardContent, CardFooter } from '#lib/components/ui/card/index.js';
  import { Button } from '#lib/components/ui/button/index.js';
  import Input from '#lib/components/ui/input/input.svelte';
  import Label from '#lib/components/ui/label/label.svelte';
  import { Badge } from '#lib/components/ui/badge/index.js';
  import StatusBadge from '#lib/components/shared/StatusBadge.svelte';
  import LoadError from '#lib/components/shared/LoadError.svelte';
  import TextTooltip from '#lib/components/shared/TextTooltip.svelte';
  import ConfirmDialog from '#lib/components/shared/ConfirmDialog.svelte';
  import DetailError from '#lib/components/shared/DetailError.svelte';
  import DetailSkeleton from '#lib/components/shared/DetailSkeleton.svelte';
  import { badAddress } from '#lib/core/api/errors.js';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import PencilIcon from '@lucide/svelte/icons/pencil';

  import {
    showErrorToast,
    showSuccessToast,
    showWarningToast,
    handleApiError
  } from '#lib/core/utils/toast.js';

  import { editFocus } from '#lib/core/utils/focus.js';
  import { errorText } from '#lib/core/utils/message.js';
  import { isUsernameValid, usernameErrorMessage } from '#lib/core/utils/validation.js';
  import { useConfirmDialog } from '#lib/stores/confirm-dialog.svelte.js';
  import type { User } from '#lib/core/api/types.js';

  import {
    fetchLocalLoginEnabled,
    localAuthApi,
    type PortalInviteStatus
  } from '#lib/core/api/localauth.js';

  const store = useUsers();
  const auth = useAuth();
  const id = $derived(Number(page.params.id));
  const editOnLoad = $derived(page.url.searchParams.has('edit'));

  $effect(() => {
    if (!auth.loading && !auth.can('users', 'read')) {
      showErrorToast('Access denied')
      goto('/', { replaceState: true })
    }
  })

  let user = $state<User | null>(null);
  let loading = $state(true);
  let loadError = $state.raw<unknown>(null);
  let attempt = $state(0); // Retry adds one, which loads the page again
  const dialog = useConfirmDialog();
  let localLoginEnabled = $state(false);
  let inviteStatus = $state<PortalInviteStatus | null>(null);
  let inviteRole = $state<string | undefined>(undefined);
  let inviteEmailVerified = $state(false);
  let inviteTotpEnabled = $state(false);
  let inviteSubmitting = $state(false);

  let portalError = $state('');

  $effect(() => {
    if (user?.email && inviteStatus === null) void loadPortalLogin(user.email)
  })

  async function loadPortalLogin(email: string) {
    portalError = ''
    try {
      localLoginEnabled = await fetchLocalLoginEnabled()
      if (!localLoginEnabled) return
      const r = await localAuthApi.inviteStatus(email)
      inviteStatus = r.inviteStatus
      inviteRole = r.role
      inviteEmailVerified = r.emailVerified
      inviteTotpEnabled = r.totpEnabled
    } catch (err: unknown) {
      portalError = errorText(err, 'Request failed')
    }
  }

  const portalRoleTooltip = $derived(
    inviteRole ? `This email's portal sign-in is a ${inviteRole} dashboard account, separate from this account-scoped user record. It no longer carries this account's data scope.` : '',
  )

  async function sendInvite() {
    if (!user) return
    inviteSubmitting = true
    try {
      const res = await localAuthApi.inviteUser({ email: user.email, name: user.name || user.username, accountId: user.accountId, appservUserId: user.id })
      inviteStatus = 'invited'
      if (res.emailSent) {
        showSuccessToast('Portal invite sent')
      } else {
        showWarningToast('Portal invite created, but the email failed to send', { description: 'Resend it once email delivery is fixed.' })
      }
    } catch (err: unknown) {
      handleApiError(err, 'Failed to send portal invite')
    } finally {
      inviteSubmitting = false
    }
  }

  async function resendInvite() {
    if (!user) return
    inviteSubmitting = true
    try {
      const res = await localAuthApi.resendInvite(user.email)
      if (res.emailSent) {
        showSuccessToast('Portal invite resent')
      } else {
        showWarningToast('Invite refreshed, but the email failed to send', { description: 'Check the EMAIL_PROVIDER configuration on the server.' })
      }
    } catch (err: unknown) {
      handleApiError(err, 'Failed to resend portal invite')
    } finally {
      inviteSubmitting = false
    }
  }

  let editing = $state(false);
  let editUsername = $state('');
  let editEmail = $state('');
  let editName = $state('');
  let editSubmitting = $state(false);
  const usernameValid = $derived(isUsernameValid(editUsername));
  const usernameError = $derived(usernameErrorMessage(editUsername));

  function startEdit() {
    if (!user) return
    editUsername = user.username
    editEmail = user.email
    editName = user.name || ''
    editing = true
  }

  function cancelEdit() {
    editing = false
    if (editOnLoad) goto(`/users/${id}`, { replaceState: true, reset: false })
  }

  async function handleUpdate(e: Event) {
    e.preventDefault()
    if (!usernameValid || !editEmail.trim()) return
    editSubmitting = true
    try {
      await store.editUser(id, {
        username: editUsername.trim(),
        email: editEmail.trim(),
        name: editName.trim() || undefined,
      })
      user = await store.getUser(id)
      editing = false
      showSuccessToast('User updated')
    } catch (err: unknown) {
      handleApiError(err, 'Failed to update user')
    } finally {
      editSubmitting = false
    }
  }

  let fetchCtrl: AbortController | undefined
  $effect(() => {
    void attempt;
    if (Number.isNaN(id)) {
      user = null;
      loadError = badAddress();
      loading = false;

      return;
    }

    fetchCtrl?.abort();
    fetchCtrl = new AbortController();

    const ctrl = fetchCtrl;

    loading = true;
    deactivateError = '';

    store.getUser(id).then((u) => {
      if (!ctrl.signal.aborted) user = u;
    }).catch((e: unknown) => {
      if (ctrl.signal.aborted) return;
      user = null;
      loadError = e;
    }).finally(() => {
      if (!ctrl.signal.aborted) loading = false;
    });
  });

  // "?edit" opens the form one time. The address keeps it after Update.
  let openedFor: number | null = null
  $effect(() => {
    if (!editOnLoad) openedFor = null
    else if (user && openedFor !== user.id && auth.can('users', 'update')) {
      openedFor = user.id
      startEdit()
    }
  })

  // The user is inactive, but some of its volume API keys are not deleted.
  let deactivateError = $state('')
  let retrying = $state(false)

  async function deactivate() {
    const result = await store.deactivateUser(user!)
    user = result.user
    editing = false
    deactivateError = result.error ?? ''
    if (!deactivateError) showSuccessToast('User deactivated')
  }

  async function retryDeactivate() {
    retrying = true
    try {
      await deactivate()
    } catch (err: unknown) {
      handleApiError(err, 'Failed to deactivate user')
    } finally {
      retrying = false
    }
  }
</script>

<svelte:head><title>{user?.username ?? 'User'} · mountOS Admin</title></svelte:head>

<div class="space-y-6">
  <div class="flex items-center gap-4">
    <Button variant="ghost" size="sm" href="/users" class="min-h-[44px] min-w-[44px] sm:min-h-6 sm:min-w-6" aria-label="Back to users"><ArrowLeft class="h-4 w-4" /></Button>
    <h1 class="min-w-0 text-2xl font-bold tracking-tight wrap-anywhere">{user?.username ?? 'User'}</h1>
    {#if user}<Badge variant="outline" style="border-color: var(--pastel-user); color: var(--pastel-user-text)">User</Badge>{/if}
    {#if inviteStatus === 'active' && inviteRole && isAdmin(inviteRole)}
      <TextTooltip text={portalRoleTooltip}><Badge variant="primary">{inviteRole}</Badge></TextTooltip>
    {/if}
  </div>

  {#if loading}
    <DetailSkeleton gridCols={2} cards={[{ rows: 3, cols: 1 }]} />
  {:else if user}
    <div class="grid gap-6 md:grid-cols-2">
      <Card cornerBrackets>
        {#if editing}
          <form onsubmit={handleUpdate} class="flex flex-col gap-6" {@attach editFocus('edit-user')}>
            <CardHeader>
              <CardTitle>Edit User</CardTitle>
            </CardHeader>
            <CardContent class="space-y-5">
              <div class="space-y-2">
                <Label for="edit-username">Username</Label>
                <Input id="edit-username" bind:value={editUsername} placeholder="Username" maxlength={16} required aria-required="true" autocomplete="username" aria-invalid={!!usernameError || undefined} aria-describedby={usernameError ? 'edit-username-error' : undefined} />
                {#if usernameError}
                  <p id="edit-username-error" class="text-destructive text-xs" role="alert">{usernameError}</p>
                {/if}
              </div>
              <div class="space-y-2">
                <Label for="edit-email">Email</Label>
                <Input id="edit-email" type="email" bind:value={editEmail} placeholder="user@example.com" required aria-required="true" autocomplete="email" />
              </div>
              <div class="space-y-2">
                <Label for="edit-name">Display Name</Label>
                <Input id="edit-name" bind:value={editName} placeholder="Display name" autocomplete="name" />
              </div>
            </CardContent>
            <CardFooter class="gap-4">
              <Button variant="primary" type="submit" size="sm" class="cyberpunk-skewed-sm" disabled={editSubmitting || !usernameValid || !editEmail.trim()}>
                {editSubmitting ? 'Updating...' : 'Update'}
              </Button>
              <Button variant="secondary" size="sm" type="button" onclick={cancelEdit} disabled={editSubmitting}>Cancel</Button>
            </CardFooter>
          </form>
        {:else}
          <CardHeader>
            <div class="flex items-center gap-3">
              <CardTitle class="flex-1">{user.username}</CardTitle>
              {#if auth.can('users', 'update')}
                <button
                  type="button"
                  id="edit-user"
                  onclick={startEdit}
                  class="inline-flex items-center justify-center min-h-[44px] min-w-[44px] sm:min-h-6 sm:min-w-6 text-muted-foreground hover:text-primary transition-[color,opacity] focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded-sm"
                  title="Edit user"
                  aria-label="Edit user"
                >
                  <PencilIcon class="size-4" aria-hidden="true" />
                </button>
              {/if}
            </div>
          </CardHeader>
          <CardContent>
            <dl class="space-y-3">
              <div>
                <dt class="text-sm font-medium text-muted-foreground">Status</dt>
                <dd class="mt-1"><StatusBadge active={user.isActive} /></dd>
              </div>
              <div>
                <dt class="text-sm font-medium text-muted-foreground">Email</dt>
                <dd class="mt-1 text-sm wrap-anywhere">{user.email}</dd>
              </div>
              <div>
                <dt class="text-sm font-medium text-muted-foreground">Display Name</dt>
                <dd class="mt-1 text-sm">{user.name || '·'}</dd>
              </div>
              {#if localLoginEnabled && inviteStatus === 'active'}
                <div>
                  <dt class="text-sm font-medium text-muted-foreground">Portal Login</dt>
                  <dd class="mt-1 flex flex-wrap gap-1.5">
                    {#if inviteRole}
                      {#if isAdmin(inviteRole)}
                        <TextTooltip text={portalRoleTooltip}><Badge variant="outline">{inviteRole}</Badge></TextTooltip>
                      {:else}
                        <Badge variant="outline">{inviteRole}</Badge>
                      {/if}
                    {/if}
                    <Badge variant={inviteEmailVerified ? 'success' : 'warning'}>
                      {inviteEmailVerified ? 'Email verified' : 'Email not verified'}
                    </Badge>
                    <Badge variant={inviteTotpEnabled ? 'success' : 'warning'}>
                      {inviteTotpEnabled ? '2FA enabled' : '2FA not enabled'}
                    </Badge>
                  </dd>
                </div>
              {:else if localLoginEnabled && inviteStatus === 'disabled'}
                <div>
                  <dt class="text-sm font-medium text-muted-foreground">Portal Login</dt>
                  <dd class="mt-1"><Badge variant="destructive">Disabled</Badge></dd>
                </div>
              {/if}
            </dl>
            {#if portalError}
              <LoadError message="The portal login of this user did not load. {portalError}" onRetry={() => user && loadPortalLogin(user.email)} />
            {/if}
            {#if deactivateError}
              <div role="alert" class="mt-4 space-y-2 rounded-sm border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
                <p>The deactivation is not complete: {deactivateError}</p>
                {#if auth.can('users', 'update')}
                  <Button variant="outline" size="sm" onclick={retryDeactivate} disabled={retrying}>
                    {retrying ? 'Deactivating...' : 'Try again'}
                  </Button>
                {/if}
              </div>
            {/if}
          </CardContent>
          {#if auth.can('users', 'update')}
            <CardFooter class="gap-2">
              {#if user.isActive}
                <Button
                  variant="destructive"
                  size="sm"
                  onclick={() => dialog.confirm('Deactivate', `Permanently deactivate "${(user!).username}"?`, deactivate, 'destructive')}
                >Deactivate</Button>
              {:else if !deactivateError}
                <Button
                  variant="outline"
                  size="sm"
                  onclick={() => dialog.confirm('Deactivate Again', `Send the deactivation of "${(user!).username}" again? This deletes volume API keys that are left in a region that did not answer.`, deactivate, 'destructive')}
                >Deactivate Again</Button>
              {/if}
              {#if auth.user?.role === ROLE.superadmin && user.username}
                <Button variant="outline" size="sm" onclick={() => dialog.confirm(
                    'Revoke Admin Sessions',
                    `Revoke all admin dashboard sessions for "${(user!).username}"? They will be signed out immediately.`,
                    async () => {
                      await store.revokeAdminSessions({ username: (user!).username!, userId: (user!).id });
                      showSuccessToast('Admin sessions revoked');
                    },
                    'destructive'
                  )}
                >Revoke Sessions</Button>
              {/if}
              {#if auth.user?.role === ROLE.superadmin && user.username && user.accountId === 0 && user.username !== auth.user.username}
                <Button variant="outline" size="sm" onclick={() => dialog.confirm(
                    'Remove Passkeys',
                    `Remove all admin dashboard passkeys of "${(user!).username}" and end the sessions? They sign in without a passkey next time.`,
                    async () => {
                      await store.removeAdminPasskeys({ username: (user!).username! });
                      showSuccessToast('Passkeys removed');
                    },
                    'destructive'
                  )}
                >Remove Passkeys</Button>
              {/if}
              {#if localLoginEnabled}
                {#if inviteStatus === 'none'}
                  <Button variant="outline" size="sm" onclick={sendInvite} disabled={inviteSubmitting}>
                    {inviteSubmitting ? 'Sending...' : 'Send Portal Invite'}
                  </Button>
                {:else if inviteStatus === 'invited'}
                  <Button variant="outline" size="sm" onclick={resendInvite} disabled={inviteSubmitting}>
                    {inviteSubmitting ? 'Sending...' : 'Resend Portal Invite'}
                  </Button>
                {/if}
              {/if}
            </CardFooter>
          {/if}
        {/if}
      </Card>
    </div>
  {:else}
    <DetailError error={loadError} noun="User" onRetry={() => attempt++} />
  {/if}
</div>

<ConfirmDialog bind:open={dialog.open} title={dialog.title} description={dialog.desc} variant={dialog.variant} onConfirm={dialog.action} />
