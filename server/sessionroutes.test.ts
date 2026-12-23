// @vitest-environment node
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { Hono } from 'hono'
import { MountOSError } from '@mountos-io/admin-sdk'
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'
import { dashboardAuth } from './auth'
import { handleError } from './errors'
import { issueSession } from './session'
import { createSessionRoutes } from './sessionroutes'
import { ROLE, type AdminUser } from './types'
import { parseSigningKey, parseVerifyKey } from '../src/lib/core/auth/jwt-keys'

const webauthn = { listCredentials: async () => [] } as never
const store = new Map<string, string>()
const redis = {
  exists: async (k: string) => store.has(k) ? 1 : 0,
  del: async (k: string) => store.delete(k) ? 1 : 0,
  srem: async () => 1,
  smembers: async () => [...store.keys()].filter(k => k.startsWith('mountos:refresh:')).map(k => k.slice('mountos:refresh:'.length)),
  pipeline: () => {
    const p = {
      set: (k: string, v: string) => { store.set(k, v); return p },
      del: (k: string) => { store.delete(k); return p },
      sadd: () => p, expire: () => p, exec: async () => [],
    }
    return p
  },
}

type Row = { id: number; isActive: boolean } | Error
let userRow: Row
let accountRow: Row
const answer = async (row: Row) => { if (row instanceof Error) throw row; return row }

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
    app = new Hono()
    app.onError(handleError)
    app.route('/', createSessionRoutes({ webauthnManager: webauthn }))
    app.get('/login', async c => c.json(await issueSession(c, webauthn, user)))
  })

  beforeEach(async () => {
    store.clear()
    userRow = { id: 7, isActive: true }
    accountRow = { id: 5, isActive: true }
    session = await dashboardAuth.signSessionToken(user)
    refresh = await dashboardAuth.signRefreshToken(user)
  })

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
      expect(await dashboardAuth.isUserRevoked(user.username)).toBe(true)
      expect(cleared(res)).toBe(2)
    })

    it.each(failed)('gives 503 and keeps the session when %s', async (_, set) => {
      set()
      const res = await send()
      expect(res.status).toBe(503)
      expect(res.headers.getSetCookie()).toEqual([])
      expect(await dashboardAuth.isUserRevoked(user.username)).toBe(false)
      userRow = { id: 7, isActive: true }
      accountRow = { id: 5, isActive: true }
      expect((await send()).status).toBe(200)
    })
  })

  it('accepts a refresh token once', async () => {
    const send = requests[0][1]
    expect((await Promise.all([send(), send()])).map(r => r.status).sort()).toEqual([200, 401])
  })
})
