import { describe, it, expect, beforeAll } from 'vitest'
import { Hono } from 'hono'
import { dashboardAuth } from './auth'
import { portalUserToAdmin } from './localauth/identity'
import type { PortalUser } from './localauth/types'
import { nowSeconds, truncateUtf8 } from './auth'
import { issueSession, setTokenCookies, CookieTooLargeError } from './session'
import { ROLE, type AdminUser } from './types'
import { parseSigningKey, parseVerifyKey } from '../src/lib/core/auth/jwt-keys'
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'

const webauthn = { listCredentials: async () => [], setAdminOwner: async () => {} } as never

function stubAuth(seed: Uint8Array) {
  const store = new Map<string, string>()
  const pipeline = { set: (k: string, v: string) => { store.set(k, v); return pipeline }, sadd: () => pipeline, expire: () => pipeline, exec: async () => [] }
  return Promise.all([
    parseSigningKey('K', 'mldsa44:' + Buffer.from(seed).toString('base64')),
    parseVerifyKey('V', Buffer.from(ml_dsa44.keygen(seed).publicKey).toString('base64')),
  ]).then(([sk, pk]) => Object.assign(dashboardAuth as object, { sessionKey: sk, sessionPub: pk, redis: { mget: async (...keys: string[]) => keys.map(() => null), pipeline: () => pipeline },
    sdk: { users: { get: async () => ({ isActive: true }) }, accounts: { get: async () => ({ isActive: true }) } } }))
}

// Appserv allows 255 chars for name and email and 100 for username.
const user = (name: string, email: string): AdminUser => ({
  id: 'u'.repeat(36), name, email, role: ROLE.superadmin, username: 'r'.repeat(100),
  accountId: 999999999, userId: 999999999, volumeId: 999999999,
})

function appFor(u: AdminUser) {
  const app = new Hono()
  app.onError((e, c) => c.json({ err: e instanceof CookieTooLargeError ? 'too-large' : 'other' }, e instanceof CookieTooLargeError ? 413 : 500))
  app.get('/', async c => c.json(await issueSession(c, webauthn, u, nowSeconds())))
  return app
}

describe('issueSession cookie size', () => {
  beforeAll(async () => { await stubAuth(new Uint8Array(32).fill(7)) })

  it('accepts the appserv maximum name and email', async () => {
    const res = await appFor(user('n'.repeat(255), 'e'.repeat(255))).request('/')
    expect(res.status).toBe(200)
  })

  it('accepts multi-byte display fields', async () => {
    const res = await appFor(user('\u00e9'.repeat(255), '\u00fc'.repeat(255))).request('/')
    expect(res.status).toBe(200)
  })

  it('refuses a token that cannot fit in a cookie with a 413', async () => {
    const app = new Hono()
    app.onError((e, c) => c.json({}, e instanceof CookieTooLargeError ? 413 : 500))
    app.get('/', c => { setTokenCookies(c, 'a'.repeat(4000), 'b'); return c.json({}) })
    expect((await app.request('/')).status).toBe(413)
  })

  it('accepts a portal user whose email is very long', async () => {
    const portal = { id: crypto.randomUUID(), email: `${'a'.repeat(300)}@example.com`, name: 'n'.repeat(255), role: ROLE.user, accountId: 999999999, appservUserId: 999999999 } as PortalUser
    expect((await appFor(portalUserToAdmin(portal)).request('/')).status).toBe(200)
  })

  it('accepts a name and email made of characters that JSON escapes', async () => {
    const res = await appFor(user('"'.repeat(255), '\\'.repeat(255))).request('/')
    expect(res.status).toBe(200)
    const ctl = await appFor(user('\u0001'.repeat(255), '\u0001'.repeat(255))).request('/')
    expect(ctl.status).toBe(200)
  })
})

describe('truncateUtf8', () => {
  it('counts JSON-escaped bytes', () => {
    expect(truncateUtf8('""""', 3)).toBe('"')
    expect(truncateUtf8('\u0001\u0001', 6)).toBe('\u0001')
  })
})
