import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import { dashboardAuth, nowSeconds, SessionInactiveError, SessionRevokedError, UserLookupError, UserRefusedError } from './auth'
import { authFailuresTotal } from './metrics'
import { setTokenCookies, clearTokenCookies, enrichUserResponse, issueSession, COOKIE_SESSION, COOKIE_REFRESH } from './session'
import { refuseRevokedSession } from './middleware'
import type { WebAuthnManager } from './webauthn'
import { ROLE, isAdmin, type AdminUser } from './types'
import { portalDb } from './localauth/db'
import { LOCAL_LOGIN_ENABLED } from './localauth/config'
import { PortalStore } from './localauth/store'
import { portalSessionKeys } from './localauth/identity'

// These two errors have their own answer in handleError. A route that turns every token error
// into a 401 must let them pass.
const hasOwnAnswer = (err: unknown) => err instanceof SessionInactiveError || err instanceof UserLookupError

// Routes that make, renew, read or end a session. They run before the auth middleware.
export function createSessionRoutes({ webauthnManager }: { webauthnManager: WebAuthnManager }) {
  const app = new Hono()

  // Provider token exchange (token in body, not URL)
  app.post('/api/auth/exchange', async (c) => {
    const authTime = nowSeconds()
    let user: AdminUser
    try {
      const { token: providerToken } = await c.req.json<{ token: string }>()
      user = await dashboardAuth.validateProviderToken(providerToken)
    } catch (err) {
      authFailuresTotal.inc({ type: 'provider_exchange' })
      if (err instanceof UserLookupError || err instanceof UserRefusedError) throw err
      return c.json({ status: 'failure', message: 'invalid provider token' }, 401)
    }
    try {
      return c.json(await issueSession(c, webauthnManager, user, authTime))
    } catch (err) {
      authFailuresTotal.inc({ type: 'provider_exchange' })
      if (err instanceof SessionInactiveError) {
        throw new UserRefusedError(`user ${JSON.stringify(user.username)} or its account is inactive`)
      }
      throw err
    }
  })

  // Session verification and cookie recovery
  app.get('/api/me', async (c) => {
    const authHeader = c.req.header('authorization')
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined
    if (bearer) {
      try {
        const user = await dashboardAuth.verifySessionToken(bearer)
        const account = await dashboardAuth.requireActive(user)
        return c.json(await enrichUserResponse(webauthnManager, user, { account }))
      } catch (err) {
        if (hasOwnAnswer(err)) throw err
        return c.json({ status: 'failure', message: err instanceof SessionRevokedError ? 'session revoked' : 'invalid session token' }, 401)
      }
    }

    const sessionCookie = getCookie(c, COOKIE_SESSION)
    const refreshCookie = getCookie(c, COOKIE_REFRESH)
    if (sessionCookie) {
      try {
        const user = await dashboardAuth.verifySessionToken(sessionCookie)
        const account = await dashboardAuth.requireActive(user)
        return c.json(await enrichUserResponse(webauthnManager, user, { token: sessionCookie, refreshToken: refreshCookie, account }))
      } catch (err) {
        if (hasOwnAnswer(err)) throw err
        if (err instanceof SessionRevokedError) {
          clearTokenCookies(c)
          return c.json({ status: 'failure', message: 'session revoked' }, 401)
        }
        // The session has expired. The refresh cookie can renew it.
      }
    }

    if (refreshCookie) {
      try {
        const { user, account, authTime } = await dashboardAuth.consumeRefreshToken(refreshCookie)
        const [token, refreshToken] = await Promise.all([
          dashboardAuth.signSessionToken(user, authTime),
          dashboardAuth.signRefreshToken(user, authTime),
        ])
        setTokenCookies(c, token, refreshToken)
        return c.json(await enrichUserResponse(webauthnManager, user, { token, refreshToken, account }))
      } catch (err) {
        if (hasOwnAnswer(err)) throw err
        clearTokenCookies(c)
      }
    }

    return c.json({ status: 'failure', message: 'unauthorized' }, 401)
  })

  app.post('/api/auth/refresh', async (c) => {
    try {
      const { refreshToken } = await c.req.json<{ refreshToken: string }>()
      const { user, authTime } = await dashboardAuth.consumeRefreshToken(refreshToken)
      const capabilities = dashboardAuth.resolveCapabilities(user.role)
      const [token, newRefreshToken] = await Promise.all([
        dashboardAuth.signSessionToken(user, authTime),
        dashboardAuth.signRefreshToken(user, authTime),
      ])
      setTokenCookies(c, token, newRefreshToken)
      return c.json({ token, refreshToken: newRefreshToken, capabilities })
    } catch (err) {
      authFailuresTotal.inc({ type: 'refresh' })
      if (hasOwnAnswer(err)) throw err
      return c.json({ status: 'failure', message: 'invalid refresh token' }, 401)
    }
  })

  // Ends the session of the tab that asks: its session token (bearer) and its refresh token (body).
  // The tabs of a browser share the cookies, so these are cleared only when they belong to the same
  // user. A request without tokens signs out the user of the cookies.
  app.post('/api/auth/logout', async (c) => {
    const authHeader = c.req.header('authorization')
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined
    const body = await c.req.json<{ refreshToken?: unknown } | null>().catch(() => null)
    const refreshToken = typeof body?.refreshToken === 'string' ? body.refreshToken : undefined
    const sessionCookie = getCookie(c, COOKIE_SESSION)
    const refreshCookie = getCookie(c, COOKIE_REFRESH)

    const tabOwner = dashboardAuth.tokenOwner(bearer) ?? dashboardAuth.tokenOwner(refreshToken)
    const cookieOwner = dashboardAuth.tokenOwner(refreshCookie) ?? dashboardAuth.tokenOwner(sessionCookie)
    const ownCookies = !tabOwner || !cookieOwner || tabOwner === cookieOwner
    if (ownCookies) clearTokenCookies(c)

    const session = bearer ?? (ownCookies ? sessionCookie : undefined)
    const refreshTokens = new Set([refreshToken, ownCookies ? refreshCookie : undefined])
    const results = await Promise.allSettled([
      session && dashboardAuth.endSessionToken(session),
      ...[...refreshTokens].map(token => token && dashboardAuth.revokeRefreshToken(token)),
    ])
    const failed = results.find(r => r.status === 'rejected')
    if (failed) {
      console.error('auth: a sign-out cannot end the session in Redis:', failed.reason)
      return c.json({ status: 'failure', message: 'cannot end the session now, try again' }, 503)
    }
    return c.json({ status: 'ok' })
  })

  return app
}

// The routes with which a superadmin takes access from another user. They run after the auth and
// step-up middleware.
export function createRevokeRoute(webauthnManager: WebAuthnManager, localLogin = LOCAL_LOGIN_ENABLED) {
  const app = new Hono()

  // Removes all passkeys of another admin and ends its sessions. email names a portal admin and
  // username names a provider admin.
  app.post('/api/auth/remove-passkeys', async (c) => {
    const caller = c.get('mountosUser')
    if (caller.role !== ROLE.superadmin) return c.json({ status: 'failure', message: 'forbidden' }, 403)
    const { username, email } = await c.req.json<{ username?: string; email?: string }>()
    await dashboardAuth.requireActive(caller)
    let id: string | null = null
    let names: string[] = []
    if (localLogin && typeof email === 'string' && email.trim() !== '') {
      const portalUser = await new PortalStore(portalDb()).findByEmail(email.trim().toLowerCase())
      if (portalUser && isAdmin(portalUser.role)) {
        id = portalUser.id
        names = portalSessionKeys(portalUser)
      }
    } else if (typeof username === 'string' && username) {
      id = await webauthnManager.adminOwner(username)
      names = [username]
    } else {
      return c.json({ status: 'failure', message: 'email or username required' }, 400)
    }
    if (id === caller.id) return c.json({ status: 'failure', message: 'remove your own passkeys in Settings, Security' }, 400)
    if (!id || !await webauthnManager.hasCredentials(id)) return c.json({ status: 'failure', message: 'no admin with a passkey was found' }, 404)
    const target = id
    await refuseRevokedSession(c)
    // The sessions end first, so that none of them can add a passkey after the removal.
    const removed = await dashboardAuth.changeAndRevoke(names, async () => {
      const count = await webauthnManager.deleteAllCredentials(target)
      console.log(`audit: admin ${caller.id} removed ${count} passkeys of admin ${target} and ended its sessions`)
      return count
    })
    return c.json({ status: 'success', removed })
  })

  // Ends all sessions of one appserv user, or of the portal user with the given email. A portal user
  // has its own session names, so userId finds the portal records of the appserv user. A portal admin
  // has no appserv user, so only its email finds it.
  app.post('/api/auth/revoke-user', async (c) => {
    const caller = c.get('mountosUser')
    if (caller.role !== ROLE.superadmin) return c.json({ status: 'failure', message: 'forbidden' }, 403)
    const { username, userId, email } = await c.req.json<{ username?: string; userId?: number; email?: string }>()
    const byEmail = localLogin && typeof email === 'string' && email.trim() !== ''
    if (!byEmail && (!username || !Number.isSafeInteger(userId))) {
      return c.json({ status: 'failure', message: 'username and userId required' }, 400)
    }
    await dashboardAuth.requireActive(caller)
    const names: string[] = []
    if (byEmail) {
      const portalUser = await new PortalStore(portalDb()).findByEmail(email.trim().toLowerCase())
      if (!portalUser) return c.json({ status: 'failure', message: 'no portal account exists for this email' }, 404)
      names.push(...portalSessionKeys(portalUser))
    } else {
      const portalUsers = localLogin ? await new PortalStore(portalDb()).findByAppservUserId(userId!) : []
      names.push(username!, ...portalUsers.flatMap(portalSessionKeys))
    }
    const counts = await Promise.all(names.map((name) => dashboardAuth.revokeUserSessions(name)))
    return c.json({ status: 'success', revokedRefreshTokens: counts.reduce((sum, r) => sum + r.refreshTokens, 0) })
  })
  return app
}
