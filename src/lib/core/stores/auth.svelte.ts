import { ROLE, type Capabilities, type UserInfo } from '#lib/core/auth/adapter.js'
import { authorize, type Action } from '#lib/core/auth/authorize.js'
import { authAdapter } from '#lib/config/auth.js'
import { setSigningOut } from '#lib/core/auth/sessionended.js'
import { dismissToast, showErrorToast, showLoadingToast } from '#lib/core/utils/toast.js'
import { useWebAuthn } from '#lib/core/stores/webauthn.svelte.js'

const webauthn = useWebAuthn()

let user = $state<UserInfo | null>(null)
let loading = $state(true)
let initialized = $state(false)
let checkFailed = $state(false)

const authenticated = $derived(user !== null)
// The server could not check the session, so it is not known if the user must sign in.
const unavailable = $derived(checkFailed && user === null)
const capabilities = $derived<Capabilities>(user?.capabilities ?? {})
const isUserRole = $derived(user?.role === ROLE.user)
const username = $derived(user?.username ?? null)
const userAccountId = $derived(user?.accountId ?? null)
const userMountosUserId = $derived(user?.userId ?? null)
const userVolumeId = $derived(user?.volumeId ?? null)

function can(resource: string, action: Action): boolean {
  return authorize(capabilities, resource, action, user)
}

function guard(resource: string, action: Action): boolean {
  if (can(resource, action)) return true
  showErrorToast('Not authorized')
  return false
}

async function init() {
  if (initialized) return
  loading = true
  try {
    user = await authAdapter.getUser()
    webauthn.setEnrollmentState(user?.webauthn)
    checkFailed = false
    initialized = true
  } catch (e) {
    // The next init asks again.
    console.warn('Session check failed:', e)
    checkFailed = true
  } finally {
    loading = false
  }
}

async function signIn() {
  await authAdapter.signIn()
}

let signOutError: string | number | undefined

// On a failure the user stays signed in, and a message that does not close by itself offers another try.
async function signOut() {
  if (signOutError !== undefined) dismissToast(signOutError)
  signOutError = undefined
  setSigningOut(true)
  const progress = showLoadingToast('Signing out...')
  try {
    await authAdapter.signOut()
  } catch (e) {
    setSigningOut(false)
    console.warn('Sign-out failed:', e)
    signOutError = showErrorToast('You are not signed out', {
      description: 'The server did not confirm the sign-out, so your session can still be open.',
      duration: Infinity,
      action: { label: 'Try again', onClick: () => { void signOut() } },
    })
    return
  } finally {
    dismissToast(progress)
  }
  user = null
}

export function useAuth() {
  return {
    get user() { return user },
    get loading() { return loading },
    get authenticated() { return authenticated },
    get unavailable() { return unavailable },
    get capabilities() { return capabilities },
    get isUserRole() { return isUserRole },
    get username() { return username },
    get userAccountId() { return userAccountId },
    get userMountosUserId() { return userMountosUserId },
    get userVolumeId() { return userVolumeId },
    can,
    guard,
    init,
    signIn,
    signOut,
  }
}
