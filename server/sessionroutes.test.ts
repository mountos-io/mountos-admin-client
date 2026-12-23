// @vitest-environment node
import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from 'vitest'
import { Hono } from 'hono'
import { MountOSError } from '@mountos-io/admin-sdk'
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'
import { dashboardAuth } from './auth'
import { handleError } from './errors'
import { issueSession } from './session'
import { createSessionRoutes } from './sessionroutes'
import { auth } from './middleware'
import { createLocalAuthRoutes } from './localauth/routes'
import { ROLE, type AdminUser } from './types'
import { parseSigningKey, parseVerifyKey } from '../src/lib/core/auth/jwt-keys'

const portalQueries: string[] = []
vi.mock('./localauth/db', () => ({
  initPortalDb: () => ({ query: async (sql: string) => { portalQueries.push(sql); return { rows: [] } } }),
}))
vi.mock('./localauth/email', () => ({ initEmailSender: async () => {} }))

const webauthn = { listCredentials: async () => [] } as never
const store = new Map<string, string>()
const expiry = new Map<string, number>()
const setKey = (k: string, v: string, ttl: number) => { store.set(k, v); expiry.set(k, Date.now() + ttl * 1000) }
const live = (k: string) => store.has(k) && expiry.get(k)! > Date.now()
const redis = {
  get: async (k: string) => live(k) ? store.get(k)! : null,
  set: async (k: string, v: string, _: string, ttl: number) => { setKey(k, v, ttl) },
  exists: async (k: string) => live(k) ? 1 : 0,
  del: async (k: string) => store.delete(k) ? 1 : 0,
  srem: async () => 1,
  smembers: async () => [...store.keys()].filter(k => k.startsWith('mountos:refresh:')).map(k => k.slice('mountos:refresh:'.length)),
  pipeline: () => {
    const p = {
      set: (k: string, v: string, _: string, ttl: number) => { setKey(k, v, ttl); return p },
      del: (k: string) => { store.delete(k); return p },
      sadd: () => p, expire: () => p, exec: async () => [],
    }
    return p
  },
}

type Row = { id: number; isActive: boolean } | Error
let userRow: Row
let accountRow: Row
let lookups = 0
const answer = async (row: Row) => { lookups++; if (row instanceof Error) throw row; return row }

const user: AdminUser = { id: 'u1', name: 'n', email: 'e@example.com', role: ROLE.user, username: 'u1', accountId: 5, userId: 7 }
const inactive: [string, () => void][] = [
  ['a user row that is not active', () => { userRow = { id: 7, isActive: false } }],
  ['a user that appserv hides', () => { userRow = new MountOSError('user not found', 404) }],
  ['an account that is not active', () => { accountRow = { id: 5, isActive: false } }],
]
const failed: [string, () => void][] = [
  ['appserv gives 500', () => { userRow = new MountOSError('failed to retrieve user', 500) }],
  ['another server gives 404', () => { userRow = new MountOSError('Not Found', 404) }],
  ['the connection fails', () => { accountRow = new TypeError('fetch failed') }],
]

let app: Hono
let session: string
let refresh: string
const refreshKeys = () => [...store.keys()].filter(k => k.startsWith('mountos:refresh:')).length
const revoked = () => store.has('mountos:revoked:u1')
const cleared = (res: Response) => res.headers.getSetCookie().filter(v => v.includes('Max-Age=0')).length
const requests: [string, () => Response | Promise<Response>][] = [
  ['refresh', () => app.request('/api/auth/refresh', { method: 'POST', body: JSON.stringify({ refreshToken: refresh }) })],
  ['me with a bearer token', () => app.request('/api/me', { headers: { authorization: `Bearer ${session}` } })],
  ['me with the session cookie', () => app.request('/api/me', { headers: { cookie: `mountos_session=${session}; mountos_refresh=${refresh}` } })],
  ['me with the refresh cookie', () => app.request('/api/me', { headers: { cookie: `mountos_refresh=${refresh}` } })],
  ['login', () => app.request('/login')],
]

describe('session routes and the state of the user', () => {
  beforeAll(async () => {
    const seed = new Uint8Array(32).fill(7)
    Object.assign(dashboardAuth as object, {
      sessionKey: await parseSigningKey('K', 'mldsa44:' + Buffer.from(seed).toString('base64')),
      sessionPub: await parseVerifyKey('V', Buffer.from(ml_dsa44.keygen(seed).publicKey).toString('base64')),
      redis,
      sdk: { users: { get: () => answer(userRow) }, accounts: { get: () => answer(accountRow) } },
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const name of ['DATABASE_URL', 'PASSWORD_PEPPER', 'TOTP_ENC_KEY', 'APP_URL']) vi.stubEnv(`MOUNTOS_PORTAL_${name}`, 'x')
    vi.stubEnv('EMAIL_PROVIDER', 'x')
    vi.stubEnv('EMAIL_FROM', 'x')
    app = new Hono()
    app.onError(handleError)
    app.route('/', createSessionRoutes({ webauthnManager: webauthn }))
    app.get('/login', async c => c.json(await issueSession(c, webauthn, user)))
    app.route('/', await createLocalAuthRoutes({ webauthnManager: webauthn }))
    app.use('/api/*', auth)
    app.get('/api/v1/x', c => c.json({}))
    app.get('/api/v1/broken', () => { throw new Error('route') })
  })

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    store.clear()
    lookups = 0
    userRow = { id: 7, isActive: true }
    accountRow = { id: 5, isActive: true }
    session = await dashboardAuth.signSessionToken(user)
    refresh = await dashboardAuth.signRefreshToken(user)
  })

  afterEach(() => { vi.useRealTimers() })

  describe.each(requests)('%s', (name, send) => {
    it('accepts an active user', async () => {
      const res = await send()
      expect(res.status).toBe(200)
      if (name !== 'refresh') expect(await res.json()).toMatchObject({ account: accountRow })
    })

    it.each(inactive)('refuses %s, revokes the sessions and clears the cookies', async (_, set) => {
      set()
      const res = await send()
      expect(res.status).toBe(401)
      expect(refreshKeys()).toBe(0)
      expect(revoked()).toBe(true)
      expect(cleared(res)).toBe(2)
    })

    it.each(failed)('gives 503 and keeps the session when %s', async (_, set) => {
      set()
      const res = await send()
      expect(res.status).toBe(503)
      expect(res.headers.getSetCookie()).toEqual([])
      expect(revoked()).toBe(false)
      userRow = { id: 7, isActive: true }
      accountRow = { id: 5, isActive: true }
      expect((await send()).status).toBe(200)
    })
  })

  describe('a data route', () => {
    const send = (path = '/api/v1/x', token = session) => app.request(path, { headers: { authorization: `Bearer ${token}` } })
    const wait = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000)

    it('asks once for requests that arrive together and for the next 60 seconds', async () => {
      const all = await Promise.all([send(), send(), send()])
      expect(all.map(r => r.status)).toEqual([200, 200, 200])
      wait(59)
      expect((await send()).status).toBe(200)
      expect(lookups).toBe(2) // one for the user, one for the account
    })

    it.each(inactive)('refuses %s after the cache time', async (_, set) => {
      expect((await send()).status).toBe(200)
      set()
      wait(61)
      const res = await send()
      expect([res.status, refreshKeys(), revoked(), cleared(res)]).toEqual([401, 0, true, 2])
    })

    it('refuses a deactivated user at once when the cached state is dropped', async () => {
      await send()
      userRow = { id: 7, isActive: false }
      await dashboardAuth.forgetActive('user', 7)
      expect((await send()).status).toBe(401)
    })

    it.each(failed)('gives 503, keeps the session and caches nothing when %s', async (_, set) => {
      set()
      const res = await send()
      expect([res.status, revoked(), cleared(res)]).toEqual([503, false, 0])
      userRow = { id: 7, isActive: false }
      accountRow = { id: 5, isActive: false }
      expect((await send()).status).toBe(401)
    })

    it('keeps the 500 of a route that fails', async () => {
      expect((await send('/api/v1/broken')).status).toBe(500)
    })

    it('accepts a sign-in after a revoke, and no token from before it', async () => {
      const revokedAt = Math.floor(Date.now() / 1000)
      await dashboardAuth.revokeUserSessions(user.username!)
      wait(1)
      const { token } = await (await app.request('/login')).json() as { token: string }
      expect((await send('/api/v1/x', token)).status).toBe(200)
      expect((await send()).status).toBe(401)
      // A refresh that ran with the revoke makes a new token with the old sign-in time.
      const renewed = await dashboardAuth.signSessionToken(user, revokedAt)
      expect((await send('/api/v1/x', renewed)).status).toBe(401)
    })
  })

  it('changes no role for an admin who is deactivated inside the cache time', async () => {
    const admin: AdminUser = { id: 'a1', name: 'a', role: ROLE.superadmin, username: 'a1', userId: 7 }
    const headers = { authorization: `Bearer ${await dashboardAuth.signSessionToken(admin)}` }
    const send = () => app.request('/api/auth/local/admin/role', { method: 'POST', headers, body: JSON.stringify({ email: 'x@example.com', role: ROLE.superadmin }) })
    expect((await app.request('/api/v1/x', { headers })).status).toBe(200)
    expect((await send()).status).toBe(404) // no such record, so the route ran
    portalQueries.length = 0
    userRow = { id: 7, isActive: false }
    expect((await send()).status).toBe(401)
    expect(portalQueries).toEqual([])
  })

  it('accepts a refresh token once', async () => {
    const send = requests[0][1]
    expect((await Promise.all([send(), send()])).map(r => r.status).sort()).toEqual([200, 401])
  })
})
