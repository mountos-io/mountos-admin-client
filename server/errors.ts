import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { CookieTooLargeError } from './session'

// HTTPException carries its own response (for example the 403 from the CSRF check). It is
// returned as is, not logged as an unhandled error.
export function handleError(err: Error, c: Context): Response {
  if (err instanceof HTTPException) return err.getResponse()
  if (err instanceof CookieTooLargeError) {
    console.error(`auth: sign-in refused for ${c.req.method} ${c.req.path}: ${err.message}`)
    return c.json({ status: 'failure', message: 'session token too large, shorten the account name or email' }, 413)
  }
  console.error(`unhandled error on ${c.req.method} ${c.req.path}:`, err)
  return c.json({ status: 'failure', message: 'internal error' }, 500)
}
