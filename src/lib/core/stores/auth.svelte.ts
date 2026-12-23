import { ROLE, type Capabilities, type UserInfo } from '#lib/core/auth/adapter.js'
import { authorize, type Action } from '#lib/core/auth/authorize.js'
import { authAdapter } from '#lib/config/auth.js'
import { showErrorToast } from '#lib/core/utils/toast.js'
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

async function signOut() {
  await authAdapter.signOut()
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
