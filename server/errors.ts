import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { SessionInactiveError, SessionRevokeError, SessionRevokedError, UserLookupError, UserRefusedError } from './auth'
import { CodeLimitError, WRONG_CODE_WINDOW } from './localauth/factor'
import { isRedisOutage } from './redis'
import { clearTokenCookies, CookieTooLargeError } from './session'

// HTTPException carries its own response (for example the 403 from the CSRF check). It is
// returned as is, not logged as an unhandled error.
export function handleError(err: Error, c: Context): Response {
  if (err instanceof HTTPException) return err.getResponse()
  if (err instanceof CookieTooLargeError) {
    console.error(`auth: sign-in refused for ${c.req.method} ${c.req.path}: ${err.message}`)
    return c.json({ status: 'failure', message: 'session token too large, shorten the account name or email' }, 413)
  }
  if (err instanceof SessionInactiveError) {
    clearTokenCookies(c)
    return c.json({ status: 'failure', message: 'account deactivated' }, 401)
  }
  if (err instanceof SessionRevokedError) {
    return c.json({ status: 'failure', message: 'session revoked, sign in again' }, 401)
  }
  if (err instanceof CodeLimitError) {
    c.header('Retry-After', String(WRONG_CODE_WINDOW))
    return c.json({ status: 'failure', message: err.message }, 429)
  }
  if (err instanceof SessionRevokeError) {
    console.error(`auth: ${err.message} for ${c.req.method} ${c.req.path}:`, err.cause)
    return c.json({ status: 'failure', message: 'cannot end the sessions of the user now, try again' }, 503)
  }
  if (err instanceof UserRefusedError) {
    console.warn(`auth: sign-in refused for ${c.req.method} ${c.req.path}: ${err.message}`, err.cause ?? '')
    return c.json({ status: 'failure', message: 'this user cannot sign in, contact your administrator' }, 403)
  }
  if (err instanceof UserLookupError) {
    console.error(`auth: ${err.message} for ${c.req.method} ${c.req.path}:`, err.cause)
    return c.json({ status: 'failure', message: 'cannot verify the user now, try again' }, 503)
  }
  if (isRedisOutage(err)) {
    console.error(`redis: no answer for ${c.req.method} ${c.req.path}:`, err)
    return c.json({ status: 'failure', message: 'the session store does not answer, try again' }, 503)
  }
  console.error(`unhandled error on ${c.req.method} ${c.req.path}:`, err)
  return c.json({ status: 'failure', message: 'internal error' }, 500)
}
