import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import { dashboardAuth, SessionInactiveError, UserLookupError } from './auth'
import { authFailuresTotal } from './metrics'
import { setTokenCookies, clearTokenCookies, enrichUserResponse, issueSession, COOKIE_SESSION, COOKIE_REFRESH } from './session'
import type { WebAuthnManager } from './webauthn'

// These two errors have their own answer in handleError. A route that turns every token error
// into a 401 must let them pass.
const hasOwnAnswer = (err: unknown) => err instanceof SessionInactiveError || err instanceof UserLookupError

// Routes that make, renew, read or end a session. They run before the auth middleware.
export function createSessionRoutes({ webauthnManager }: { webauthnManager: WebAuthnManager }) {
  const app = new Hono()

  // Provider token exchange (token in body, not URL)
  app.post('/api/auth/exchange', async (c) => {
    try {
      const { token: providerToken } = await c.req.json<{ token: string }>()
      const user = await dashboardAuth.validateProviderToken(providerToken)
      return c.json(await issueSession(c, webauthnManager, user))
    } catch (err) {
      authFailuresTotal.inc({ type: 'provider_exchange' })
      if (hasOwnAnswer(err)) throw err
      return c.json({ status: 'failure', message: 'invalid provider token' }, 401)
    }
  })

  // Session verification and cookie recovery
  app.get('/api/me', async (c) => {
    const authHeader = c.req.header('authorization')
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined
    if (bearer) {
      try {
        const user = await dashboardAuth.verifySessionToken(bearer)
        if (await dashboardAuth.isUserRevoked(user.username)) {
          return c.json({ status: 'failure', message: 'session revoked' }, 401)
        }
        const account = await dashboardAuth.requireActive(user)
        return c.json(await enrichUserResponse(webauthnManager, user, { account }))
      } catch (err) {
        if (hasOwnAnswer(err)) throw err
        return c.json({ status: 'failure', message: 'invalid session token' }, 401)
      }
    }

    const sessionCookie = getCookie(c, COOKIE_SESSION)
    const refreshCookie = getCookie(c, COOKIE_REFRESH)
    if (sessionCookie) {
      try {
        const user = await dashboardAuth.verifySessionToken(sessionCookie)
        if (await dashboardAuth.isUserRevoked(user.username)) {
          clearTokenCookies(c)
          return c.json({ status: 'failure', message: 'session revoked' }, 401)
        }
        const account = await dashboardAuth.requireActive(user)
        return c.json(await enrichUserResponse(webauthnManager, user, { token: sessionCookie, refreshToken: refreshCookie, account }))
      } catch (err) {
        if (hasOwnAnswer(err)) throw err
        // The session has expired. The refresh cookie can renew it.
      }
    }

    if (refreshCookie) {
      try {
        const { user, account } = await dashboardAuth.consumeRefreshToken(refreshCookie)
        const [token, refreshToken] = await Promise.all([
          dashboardAuth.signSessionToken(user),
          dashboardAuth.signRefreshToken(user),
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
      const { user } = await dashboardAuth.consumeRefreshToken(refreshToken)
      const capabilities = dashboardAuth.resolveCapabilities(user.role)
      const [token, newRefreshToken] = await Promise.all([
        dashboardAuth.signSessionToken(user),
        dashboardAuth.signRefreshToken(user),
      ])
      setTokenCookies(c, token, newRefreshToken)
      return c.json({ token, refreshToken: newRefreshToken, capabilities })
    } catch (err) {
      authFailuresTotal.inc({ type: 'refresh' })
      if (hasOwnAnswer(err)) throw err
      return c.json({ status: 'failure', message: 'invalid refresh token' }, 401)
    }
  })

  app.post('/api/auth/logout', async (c) => {
    const refreshCookie = getCookie(c, COOKIE_REFRESH)
    if (refreshCookie) await dashboardAuth.revokeRefreshToken(refreshCookie)
    clearTokenCookies(c)
    return c.json({ status: 'ok' })
  })

  return app
}
