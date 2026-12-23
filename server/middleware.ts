import type { Context, MiddlewareHandler } from 'hono'
import { getCookie } from 'hono/cookie'
import { dashboardAuth, SessionRevokedError, UserLookupError } from './auth'
import { COOKIE_SESSION } from './session'
import type { AdminUser } from './types'

// Lets a request pass with the session of an active user. The state of the user can be up to
// 60 seconds old, and fresh asks appserv each time. handleError answers for an inactive user and
// for a failed lookup. cookie also accepts the session cookie.
export function sessionAuth({ cookie = false, fresh = false } = {}): MiddlewareHandler {
  return async (c, next) => {
    const authHeader = c.req.header('authorization')
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined
    const token = bearer ?? (cookie ? getCookie(c, COOKIE_SESSION) : undefined)
    if (!token) return c.json({ status: 'failure', message: 'unauthorized' }, 401)

    let user: AdminUser
    let authTime: number
    try {
      ({ user, authTime } = await dashboardAuth.readSessionToken(token))
    } catch (err) {
      if (err instanceof UserLookupError) throw err
      return c.json({ status: 'failure', message: err instanceof SessionRevokedError ? 'session revoked' : 'unauthorized' }, 401)
    }
    if (fresh) await dashboardAuth.requireActive(user)
    else await dashboardAuth.requireActiveCached(user)
    c.set('mountosUser', user)
    c.set('mountosAuthTime', authTime)
    await next()
  }
}

export const auth = sessionAuth()

// Refuses a request whose session was revoked after its session check. A route calls it after it
// read the body and just before the change, because a slow body can hold the request open.
export const refuseRevokedSession = (c: Context) =>
  dashboardAuth.refuseRevoked(c.get('mountosUser').username, c.get('mountosAuthTime'))
