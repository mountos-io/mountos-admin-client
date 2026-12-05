import { describe, it, expect } from 'vitest'
import { Hono } from 'hono'
import { csrf } from 'hono/csrf'
import { handleError } from './errors'
import { CookieTooLargeError } from './session'

function app() {
  const a = new Hono()
  a.onError(handleError)
  a.use('/api/*', csrf())
  a.post('/api/x', c => c.json({}))
  a.get('/large', () => { throw new CookieTooLargeError('big') })
  a.get('/boom', () => { throw new Error('boom') })
  return a
}

describe('handleError', () => {
  it('keeps the 403 of a CSRF-rejected cross-origin POST', async () => {
    const res = await app().request('http://localhost/api/x', {
      method: 'POST',
      headers: { origin: 'http://evil.example', 'content-type': 'application/x-www-form-urlencoded' },
    })
    expect(res.status).toBe(403)
  })

  it('maps a too-large cookie to 413', async () => {
    expect((await app().request('/large')).status).toBe(413)
  })

  it('maps other errors to 500', async () => {
    expect((await app().request('/boom')).status).toBe(500)
  })
})
