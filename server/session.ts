import type { Context } from 'hono'
import { getCookie, setCookie, deleteCookie } from 'hono/cookie'
import { isAdmin, type AdminUser } from './types'
import { dashboardAuth, UserLookupError } from './auth'
import type { WebAuthnManager } from './webauthn'

export const COOKIE_SESSION = 'mountos_session'
export const COOKIE_REFRESH = 'mountos_refresh'

function cookieOpts() {
  return { httpOnly: true, sameSite: 'Strict' as const, path: '/', secure: process.env.NODE_ENV !== 'development' }
}

// Browsers drop a cookie above 4096 bytes without notice, which would loop the login.
// The margin covers the cookie attributes.
const MAX_COOKIE_VALUE = 4096 - 120

// Thrown when a token cannot fit in a cookie. The server maps it to a 413 response.
export class CookieTooLargeError extends Error {}

function assertCookieFits(name: string, value: string) {
  if (name.length + value.length > MAX_COOKIE_VALUE) {
    throw new CookieTooLargeError(`${name} cookie is ${name.length + value.length} bytes and would exceed the 4096-byte browser limit`)
  }
}

export function setTokenCookies(c: Context, token: string, refreshToken: string) {
  assertCookieFits(COOKIE_SESSION, token)
  assertCookieFits(COOKIE_REFRESH, refreshToken)
  const opts = cookieOpts()
  setCookie(c, COOKIE_SESSION, token, { ...opts, maxAge: dashboardAuth.sessionTTL })
  setCookie(c, COOKIE_REFRESH, refreshToken, { ...opts, maxAge: dashboardAuth.refreshTTL })
}

export function clearTokenCookies(c: Context) {
  const opts = cookieOpts()
  deleteCookie(c, COOKIE_SESSION, opts)
  deleteCookie(c, COOKIE_REFRESH, opts)
}

export { getCookie }

export async function webauthnState(webauthnManager: WebAuthnManager, userId: string) {
  const creds = await webauthnManager.listCredentials(userId).catch((err: unknown) => {
    throw new UserLookupError('passkey lookup failed', { cause: err })
  })
  return { enrolled: creds.length > 0, credentialCount: creds.length }
}

export async function enrichUserResponse(webauthnManager: WebAuthnManager, user: AdminUser, extra: Record<string, unknown> = {}) {
  const capabilities = dashboardAuth.resolveCapabilities(user.role)
  const webauthn = await webauthnState(webauthnManager, user.id)
  return { user, capabilities, webauthn, ...extra }
}

// Issues session+refresh tokens and sets cookies — the single path any login
// method (provider exchange, local password+TOTP) uses to establish a session.
// authTime is the time, in seconds, just before the first proof of identity (the password, not
// the second factor), so a revoke during the sign-in stops it. A deactivated user gets no token.
// sessionId continues a session: a sign-out of that session also ends the new tokens.
export async function issueSession(c: Context, webauthnManager: WebAuthnManager, user: AdminUser, authTime: number, sessionId?: string) {
  await dashboardAuth.refuseRevoked(user.username, authTime, sessionId)
  const account = await dashboardAuth.requireActive(user)
  // Each sign-in writes the record, so a failure does not stop this one.
  if (user.username && isAdmin(user.role)) {
    await webauthnManager.setAdminOwner(user.username, user.id)
      .catch((err: unknown) => console.error(`auth: cannot store the owner record of admin ${user.username}:`, err))
  }
  const { token, refreshToken } = await dashboardAuth.signTokens(user, authTime, sessionId)
  setTokenCookies(c, token, refreshToken)
  return enrichUserResponse(webauthnManager, user, { token, refreshToken, account })
}
