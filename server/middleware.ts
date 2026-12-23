import type { Context, MiddlewareHandler } from 'hono'
import { getCookie } from 'hono/cookie'
import { dashboardAuth, SessionRevokedError, UserLookupError } from './auth'
import { COOKIE_SESSION } from './session'
import type { AdminUser } from './types'

// Lets a request pass with the session of an active user. The state of the user can be up to
// 60 seconds old, and fresh asks appserv each time. handleError answers for an inactive user and
// for a failed lookup. cookie also accepts the session cookie. It reads the whole body and then asks
// for a revoke again, because a slow body can hold a request open past the revoke of its session.
export function sessionAuth({ cookie = false, fresh = false } = {}): MiddlewareHandler {
  return async (c, next) => {
    const authHeader = c.req.header('authorization')
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined
    const token = bearer ?? (cookie ? getCookie(c, COOKIE_SESSION) : undefined)
    if (!token) return c.json({ status: 'failure', message: 'unauthorized' }, 401)

    let user: AdminUser
    let authTime: number
    let tokenId: string | undefined
    try {
      ({ user, authTime, tokenId } = await dashboardAuth.readSessionToken(token))
    } catch (err) {
      if (err instanceof UserLookupError) throw err
      return c.json({ status: 'failure', message: err instanceof SessionRevokedError ? 'session revoked' : 'unauthorized' }, 401)
    }
    if (fresh) await dashboardAuth.requireActive(user)
    else await dashboardAuth.requireActiveCached(user)
    c.set('mountosUser', user)
    c.set('mountosAuthTime', authTime)
    c.set('mountosTokenId', tokenId)
    if (!['GET', 'HEAD'].includes(c.req.method)) {
      // The request keeps the body for the route. A failed read fails there again.
      await c.req.arrayBuffer().catch(() => {})
      await refuseRevokedSession(c)
    }
    await next()
  }
}

export const auth = sessionAuth()

// Refuses a request whose session was revoked or signed out after its session check. sessionAuth calls it for each
// request with a body, and a route that changes a factor calls it again just before the change.
export const refuseRevokedSession = (c: Context) =>
  dashboardAuth.refuseRevoked(c.get('mountosUser').username, c.get('mountosAuthTime'), c.get('mountosTokenId'))
