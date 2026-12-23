// @vitest-environment node
import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from 'vitest'
import { Hono } from 'hono'
import * as OTPAuth from 'otpauth'
import { MountOSError } from '@mountos-io/admin-sdk'
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'
import { dashboardAuth, nowSeconds } from './auth'
import { handleError } from './errors'
import { issueSession } from './session'
import { createRevokeRoute, createSessionRoutes } from './sessionroutes'
import { auth } from './middleware'
import { createStepUpMiddleware } from './stepup'
import { createLocalAuthRoutes } from './localauth/routes'
import { encryptTotpSecret, generateTotpSecret, hashPassword } from './localauth/crypto'
import { ROLE, type AdminUser } from './types'
import { parseSigningKey, parseVerifyKey, signJwt } from '../src/lib/core/auth/jwt-keys'

const portalQueries: string[] = []
let portalUser: Record<string, unknown> | undefined // the one row of portal_users
const portalQuery = async (sql: string, args: unknown[] = []) => {
  portalQueries.push(sql)
  if (sql.includes('SET password_hash')) portalUser!.password_hash = args[1]
  if (sql.includes('FROM portal_users') && portalUser) return { rows: [{ ...portalUser }] }
  return { rows: sql.includes('RETURNING') && portalUser ? [{ id: 'c1', user_id: portalUser.id }] : [] }
}
vi.mock('./localauth/db', () => {
  const query = (sql: string, args?: unknown[]) => portalQuery(sql, args)
  const pool = { query, connect: async () => ({ query, release: () => {} }) }
  return { initPortalDb: () => pool, portalDb: () => pool }
})
vi.mock('./localauth/email', () => ({ initEmailSender: async () => {} }))

let passkeyChecks = 0
let hasPasskey = false
const stepUpTokens = new Set<string>()
const webauthn = {
  listCredentials: async () => [],
  hasCredentials: async () => hasPasskey,
  setAdminOwner: async () => {},
  consumeStepUpToken: async (token: string) => stepUpTokens.delete(token),
  generateAuthenticationOptions: async () => { passkeyChecks++; return {} },
  verifyAuthentication: async () => { passkeyChecks++; return 't' },
} as never
const store = new Map<string, string>()
const expiry = new Map<string, number>()
const setKey = (k: string, v: string, ttl: number) => { store.set(k, v); expiry.set(k, Date.now() + ttl * 1000) }
const live = (k: string) => store.has(k) && expiry.get(k)! > Date.now()
const redis = {
  get: async (k: string) => live(k) ? store.get(k)! : null,
  mget: async (...keys: string[]) => keys.map(k => live(k) ? store.get(k)! : null),
  set: async (k: string, v: string, _: string, ttl: number) => { setKey(k, v, ttl); return 'OK' },
  // The renewal of a refresh token, the replaced mark of a revoke, or a count of wrong codes under the limit.
  eval: async (_: string, __: number, k: string, tagKey: string, time: string, tag: string, ttl: number, id: string, renewedTTL: number) => {
    if (k.startsWith('mountos:refresh:')) {
      const [used, marks] = [store.delete(k), await redis.mget(tagKey, time)]
      if (used && marks[1] === null) setKey(tag, id, renewedTTL)
      return [used ? 1 : 0, marks]
    }
    if (!k.startsWith('mountos:revoked:')) return [1, 1, 5]
    const previous = [k, tagKey].map(key => live(key) ? store.get(key)! : null)
    setKey(k, time, ttl)
    setKey(tagKey, tag, ttl)
    return previous
  },
  zrem: async () => 1,
  exists: async (k: string) => live(k) ? 1 : 0,
  del: async (k: string) => store.delete(k) ? 1 : 0,
  smembers: async () => [...store.keys()].filter(k => k.startsWith('mountos:refresh:')).map(k => k.slice('mountos:refresh:'.length)),
  pipeline: () => {
    const p = {
      set: (k: string, v: string, _: string, ttl: number) => { setKey(k, v, ttl); return p },
      del: (k: string) => { store.delete(k); return p },
      sadd: () => p, srem: () => p, expire: () => p, exec: async (): Promise<unknown[]> => [],
    }
    return p
  },
}

type Row = { id: number; isActive: boolean } | Error
let userRow: Row
let accountRow: Row
let lookups = 0
type Item = { id: number; username: string; isActive: boolean }
type ListOptions = { accountId: number; username?: string; search?: string; limit: number }
let listUsers: (opts: ListOptions) => Promise<{ items: Item[] }>
let addUser: () => Promise<{ id: number }>
const answer = async (row: Row) => { lookups++; if (row instanceof Error) throw row; return row }

const totpKey = Buffer.alloc(32, 1).toString('base64')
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
      providerPub: await parseVerifyKey('V', Buffer.from(ml_dsa44.keygen(seed).publicKey).toString('base64')),
      sdk: { users: { get: () => answer(userRow), list: (opts: ListOptions) => listUsers(opts), add: () => addUser() }, accounts: { get: () => answer(accountRow) } },
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const name of ['DATABASE_URL', 'PASSWORD_PEPPER', 'APP_URL']) vi.stubEnv(`MOUNTOS_PORTAL_${name}`, 'x')
    vi.stubEnv('MOUNTOS_PORTAL_TOTP_ENC_KEY', totpKey)
    vi.stubEnv('EMAIL_PROVIDER', 'x')
    vi.stubEnv('EMAIL_FROM', 'x')
    app = new Hono()
    app.onError(handleError)
    app.route('/', createSessionRoutes({ webauthnManager: webauthn }))
    app.get('/login', async c => c.json(await issueSession(c, webauthn, user, nowSeconds())))
    app.route('/', await createLocalAuthRoutes({ webauthnManager: webauthn, stepUp: createStepUpMiddleware(webauthn) }))
    app.use('/api/*', auth)
    app.use('/api/*', createStepUpMiddleware(webauthn))
    app.route('/', createRevokeRoute(webauthn, true))
    app.get('/api/v1/x', c => c.json({}))
    app.get('/api/v1/broken', () => { throw new Error('route') })
  })

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    store.clear()
    lookups = 0
    passkeyChecks = 0
    hasPasskey = false
    stepUpTokens.clear()
    stepUpTokens.add('fresh')
    portalUser = undefined
    portalQueries.length = 0
    userRow = { id: 7, isActive: true }
    accountRow = { id: 5, isActive: true }
    const tokens = await dashboardAuth.signTokens(user, nowSeconds())
    session = tokens.token
    refresh = tokens.refreshToken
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

  describe('a Redis failure', () => {
    const down = async (): Promise<never> => { throw new Error('down') }
    const failedCommand = () => {
      const p = { set: () => p, del: () => p, sadd: () => p, srem: () => p, expire: () => p, exec: async () => [[new Error('down'), null]] }
      return p
    }
    it.each([
      ['refresh', 'mget'], ['refresh', 'exists'], ['refresh', 'eval'],
      ['me with the refresh cookie', 'mget'], ['me with the refresh cookie', 'exists'], ['me with the refresh cookie', 'eval'],
    ] as const)('%s gives 503 when %s fails, and keeps the session', async (name, command) => {
      const send = requests.find(([n]) => n === name)![1]
      const spy = vi.spyOn(redis, command).mockImplementationOnce(down)
      const res = await send()
      expect([res.status, res.headers.getSetCookie(), spy.mock.calls.length]).toEqual([503, [], 1])
      spy.mockRestore()
      expect((await send()).status).toBe(200)
    })

    it.each(requests.filter(([name]) => name.startsWith('me')))('%s gives 503 when the passkey lookup fails, and clears no cookie', async (name, send) => {
      const spy = vi.spyOn(webauthn as { listCredentials: () => Promise<never> }, 'listCredentials').mockImplementationOnce(down)
      const res = await send()
      spy.mockRestore()
      expect([res.status, cleared(res), res.headers.getSetCookie().length]).toEqual([503, 0, name.endsWith('refresh cookie') ? 2 : 0])
      // A renewal has used up the refresh token of the cookie, so the answer has the next one.
      const renewed = res.headers.getSetCookie().map(v => v.split(';')[0]).join('; ')
      if (!renewed) return expect((await send()).status).toBe(200)
      expect((await app.request('/api/me', { headers: { cookie: renewed } })).status).toBe(200)
    })

    it('gives no token at a sign-in when Redis does not store the refresh token', async () => {
      const spy = vi.spyOn(redis, 'pipeline').mockImplementationOnce(failedCommand as never)
      const res = await app.request('/login')
      spy.mockRestore()
      expect([res.status, res.headers.getSetCookie()]).toEqual([503, []])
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

  describe('the sessions of a portal user', () => {
    const root: AdminUser = { id: 'a1', name: 'a', role: ROLE.superadmin, username: 'a1' }
    const id = '3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c'
    let portalSession: string
    const read = (token: string) => app.request('/api/v1/x', { headers: { authorization: `Bearer ${token}` } })

    beforeEach(async () => {
      portalUser = { id, email: 'e@example.com', name: 'n', role: ROLE.superadmin, status: 'active' }
      portalSession = await dashboardAuth.signSessionToken({ ...root, id, username: `local:${id}` })
      expect((await read(portalSession)).status).toBe(200)
    })

    it.each([
      ['a change of its role', '/api/auth/local/admin/role', { email: 'e@example.com', role: ROLE.l2admin }],
      ['Revoke Sessions of its appserv user', '/api/auth/revoke-user', { username: 'appserv-name', userId: 7 }],
      ['Revoke Sessions of its email', '/api/auth/revoke-user', { email: ' E@example.com ' }],
    ])('end at %s', async (_, path, body) => {
      const headers = { authorization: `Bearer ${await dashboardAuth.signSessionToken(root)}` }
      expect((await app.request(path, { method: 'POST', headers, body: JSON.stringify(body) })).status).toBe(200)
      expect((await read(portalSession)).status).toBe(401)
    })

    it.each([{ username: 'appserv-name', userId: 7 }, { email: 'e@example.com' }])('do not end at Revoke Sessions %o without the passkey of the caller', async (body) => {
      hasPasskey = true
      const authorization = `Bearer ${await dashboardAuth.signSessionToken(root)}`
      const revoke = (headers = {}) => app.request('/api/auth/revoke-user', { method: 'POST', headers: { authorization, ...headers }, body: JSON.stringify(body) })
      const res = await revoke()
      expect([res.status, await res.json()]).toMatchObject([403, { status: 'step-up-required' }])
      expect((await read(portalSession)).status).toBe(200)
      expect((await revoke({ 'X-StepUp-Token': 'fresh' })).status).toBe(200)
      expect((await read(portalSession)).status).toBe(401)
    })

    it.each([
      ['admin/role', { email: 'e@example.com', role: ROLE.l2admin }, 'UPDATE portal_users'],
      ['invite/admin', { email: 'new@example.com', name: 'n', role: ROLE.l2admin }, 'INSERT INTO portal_users'],
    ])('%s asks a superadmin who has a passkey for it, one time for each request', async (path, body, change) => {
      const authorization = `Bearer ${await dashboardAuth.signSessionToken(root)}`
      const send = async (headers = {}) => {
        portalQueries.length = 0
        const res = await app.request(`/api/auth/local/${path}`, { method: 'POST', headers: { authorization, ...headers }, body: JSON.stringify(body) })
        return [res.status, (await res.json() as { status: string }).status, portalQueries.some(q => q.includes(change))]
      }
      hasPasskey = true
      expect(await send()).toEqual([403, 'step-up-required', false])
      expect((await read(portalSession)).status).toBe(200)
      expect(await send({ 'X-StepUp-Token': 'fresh' })).toEqual([200, 'ok', true])
      expect(await send({ 'X-StepUp-Token': 'fresh' })).toEqual([403, 'step-up-invalid', false])
      hasPasskey = false
      expect(await send()).toEqual([200, 'ok', true])
    })

    it('do not end at Revoke Sessions of a lower admin', async () => {
      const headers = { authorization: `Bearer ${await dashboardAuth.signSessionToken({ ...root, role: ROLE.l1admin })}` }
      const res = await app.request('/api/auth/revoke-user', { method: 'POST', headers, body: JSON.stringify({ email: 'e@example.com' }) })
      expect(res.status).toBe(403)
      expect((await read(portalSession)).status).toBe(200)
    })
  })

  describe('a sign-in with a provider token', () => {
    const exchange = async (claims: object, { ttlSeconds = 60 } = {}) => {
      const key = await parseSigningKey('K', 'mldsa44:' + Buffer.from(new Uint8Array(32).fill(7)).toString('base64'))
      const token = await signJwt(key, { name: 'n', ...claims }, { subject: 's1', audience: 'mountos/dashboard', ttlSeconds, jti: 'j' })
      const log = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn')].map(spy => spy.mockReset().mockImplementation(() => {}))
      const res = await app.request('/api/auth/exchange', { method: 'POST', body: JSON.stringify({ token }) })
      const logged = log.flatMap(spy => spy.mock.calls.flat().map(String)).join(' ')
      expect(logged).not.toContain(token)
      return { answer: [res.status, (await res.json() as { message?: string }).message], logged }
    }
    const admin = { role: ROLE.superadmin, username: 'adm' }
    const member = { role: ROLE.user, username: 'mem', account_id: 5 }
    const refused = [403, 'this user cannot sign in, contact your administrator']
    const unavailable = [503, 'cannot verify the user now, try again']

    beforeEach(() => {
      listUsers = async () => ({ items: [] })
      addUser = async () => ({ id: 7 })
    })

    it('accepts an admin whose system user is new, and an active user', async () => {
      expect((await exchange(admin)).answer).toEqual([200, undefined])
      listUsers = async () => ({ items: [{ id: 7, username: 'mem', isActive: true }] })
      expect((await exchange(member)).answer).toEqual([200, undefined])
    })

    it.each([[member, 5], [admin, 0]])('finds %o behind 11 newer users with a longer name', async (claims, accountId) => {
      const rows = Array.from({ length: 11 }, (_, i) => ({ id: 100 - i, username: `${claims.username}${i}`, isActive: true }))
      rows.push({ id: 7, username: claims.username, isActive: true })
      listUsers = async (opts) => ({ items: rows
        .filter(r => opts.accountId === accountId && (!opts.username || r.username === opts.username) && r.username.includes(opts.search ?? ''))
        .slice(0, opts.limit) })
      addUser = () => Promise.reject(new MountOSError('username already exists in this account', 409))
      expect((await exchange(claims)).answer).toEqual([200, undefined])
    })

    it('refuses a token that is not valid with 401', async () => {
      const invalid = [401, 'invalid provider token']
      expect((await exchange(admin, { ttlSeconds: -120 })).answer).toEqual(invalid)
      expect((await exchange({ role: ROLE.user, username: 'mem' })).answer).toEqual(invalid)
      for (const body of ['', 'null', '{}', '{"token":7}', '{"token":"a.b.c"}']) {
        const res = await app.request('/api/auth/exchange', { method: 'POST', body })
        expect([body, res.status, (await res.json() as { message: string }).message]).toEqual([body, ...invalid])
      }
    })

    it.each([
      ['400', new MountOSError('bad accountId', 400)],
      ['500', new MountOSError('appserv down', 500)],
      ['no answer', new TypeError('fetch failed')],
    ])('gives 503 and logs the cause when appserv gives %s', async (_, err) => {
      addUser = () => Promise.reject(err)
      const added = await exchange(admin)
      expect(added.answer).toEqual(unavailable)
      expect(added.logged).toContain('creation of system user "adm" failed for POST /api/auth/exchange')
      expect(added.logged).toContain(err.message)
      listUsers = () => Promise.reject(err)
      for (const claims of [admin, member]) {
        const { answer, logged } = await exchange(claims)
        expect(answer).toEqual(unavailable)
        expect(logged).toContain(err.message)
      }
    })

    it('gives one text for an unknown user, an inactive user and an inactive account', async () => {
      expect((await exchange(member)).answer).toEqual(refused)
      listUsers = async () => ({ items: [{ id: 7, username: 'mem', isActive: false }] })
      expect((await exchange(member)).answer).toEqual(refused)
      listUsers = async () => ({ items: [{ id: 7, username: 'mem', isActive: true }] })
      accountRow = { id: 5, isActive: false }
      expect((await exchange(member)).answer).toEqual(refused)
      addUser = () => Promise.reject(new MountOSError('username already exists in this account', 409))
      const { answer, logged } = await exchange(admin)
      expect(answer).toEqual(refused)
      expect(logged).toContain('username already exists')
    })
  })

  describe('a sign-out', () => {
    const other: AdminUser = { ...user, id: 'u2', username: 'u2' }
    const logout = (headers: Record<string, string>, refreshToken?: string) =>
      app.request('/api/auth/logout', { method: 'POST', headers, body: JSON.stringify({ refreshToken }) })
    const cookies = (token: string, refreshToken: string) => `mountos_session=${token}; mountos_refresh=${refreshToken}`
    const read = async (token: string, path = '/api/v1/x') => (await app.request(path, { headers: { authorization: `Bearer ${token}` } })).status
    const renew = async (refreshToken: string) =>
      (await app.request('/api/auth/refresh', { method: 'POST', body: JSON.stringify({ refreshToken }) })).status

    it('ends the session of its tab, and no session of the user in another browser', async () => {
      const elsewhere = await dashboardAuth.signTokens(user, nowSeconds())
      const res = await logout({ authorization: `Bearer ${session}`, cookie: cookies(session, refresh) }, refresh)
      expect([res.status, cleared(res)]).toEqual([200, 2])
      expect([await read(session), await read(session, '/api/me'), await renew(refresh)]).toEqual([401, 401, 401])
      expect([await read(elsewhere.token), await renew(elsewhere.refreshToken)]).toEqual([200, 200])
    })

    it('ends the session of the tab and the one of the cookies of the same user', async () => {
      const cookie = await dashboardAuth.signTokens(user, nowSeconds())
      const res = await logout({ authorization: `Bearer ${session}`, cookie: cookies(cookie.token, cookie.refreshToken) })
      expect([res.status, cleared(res)]).toEqual([200, 2])
      expect([await read(session), await renew(refresh), await read(cookie.token), await renew(cookie.refreshToken)]).toEqual([401, 401, 401, 401])
    })

    it('with an expired session token ends its session and the one of the cookies', async () => {
      vi.setSystemTime(Date.now() + 25 * 3600 * 1000)
      const cookie = await dashboardAuth.signTokens(user, nowSeconds())
      await logout({ authorization: `Bearer ${session}`, cookie: cookies(cookie.token, cookie.refreshToken) })
      expect([await renew(refresh), await read(cookie.token), await renew(cookie.refreshToken)]).toEqual([401, 401, 401])
    })

    it.each(['valid', 'expired'])('of user A with a session token that is %s keeps the session of user B in another tab', async (state) => {
      if (state === 'expired') vi.setSystemTime(Date.now() + 25 * 3600 * 1000)
      const b = await dashboardAuth.signTokens(other, nowSeconds())
      const res = await logout({ authorization: `Bearer ${session}`, cookie: cookies(b.token, b.refreshToken) }, refresh)
      expect([res.status, cleared(res)]).toEqual([200, 0])
      expect([await read(session), await renew(refresh)]).toEqual([401, 401])
      expect([await read(b.token), await renew(b.refreshToken)]).toEqual([200, 200])
    })

    it('without tokens ends the session of the cookies', async () => {
      const res = await logout({ cookie: cookies(session, refresh) })
      expect([res.status, cleared(res), await read(session), await renew(refresh)]).toEqual([200, 2, 401, 401])
    })

    it('ends the tokens that a refresh made just before it', async () => {
      const res = await app.request('/api/auth/refresh', { method: 'POST', body: JSON.stringify({ refreshToken: refresh }) })
      const renewed = await res.json() as { token: string; refreshToken: string }
      expect(await read(renewed.token)).toBe(200)
      await logout({ authorization: `Bearer ${session}` }, refresh)
      expect([await read(renewed.token), await renew(renewed.refreshToken)]).toEqual([401, 401])
    })

    it('stops a refresh that has passed its first check', async () => {
      const active = vi.spyOn(dashboardAuth, 'requireActive').mockImplementationOnce(async () => {
        await logout({ authorization: `Bearer ${session}` })
        return undefined
      })
      expect(await renew(refresh)).toBe(401)
      active.mockRestore()
      expect(refreshKeys()).toBe(0)
    })

    it('ends a session that has no user name', async () => {
      const token = await dashboardAuth.signSessionToken({ id: 'x', name: 'x', role: ROLE.l2admin })
      expect(await read(token)).toBe(200)
      await logout({ authorization: `Bearer ${token}` })
      expect(await read(token)).toBe(401)
    })

    it('stores a mark for a genuine token only, for longer than a refresh token lives', async () => {
      const ended = () => [...store.keys()].filter(k => k.startsWith('mountos:ended:'))
      await logout({ authorization: `Bearer ${session.slice(0, -8)}AAAAAAAA` })
      expect(ended()).toEqual([])
      await logout({ authorization: `Bearer ${session}` }, refresh)
      expect(ended()).toHaveLength(1)
      expect((expiry.get(ended()[0])! - Date.now()) / 1000).toBeCloseTo(dashboardAuth.refreshTTL + 60, -1)
    })

    it('gives 503 when Redis does not store the end, and the next try ends the session', async () => {
      const pipeline = vi.spyOn(redis, 'pipeline').mockImplementationOnce(() => {
        const p = { set: () => p, del: () => p, sadd: () => p, srem: () => p, expire: () => p, exec: async () => [[new Error('down'), null]] }
        return p
      })
      const send = () => logout({ authorization: `Bearer ${session}`, cookie: cookies(session, refresh) }, refresh)
      const res = await send()
      pipeline.mockRestore()
      expect([res.status, res.headers.getSetCookie(), await read(session)]).toEqual([503, [], 200])
      const again = await send()
      expect([again.status, cleared(again), await read(session), await renew(refresh)]).toEqual([200, 2, 401, 401])
    })

    it('is checked with one command of Redis for each request', async () => {
      const calls = ['get', 'mget', 'exists'].map(name => vi.spyOn(redis, name as 'get'))
      await read(session)
      await read(session)
      expect(calls.map(c => c.mock.calls.length)).toEqual([0, 2, 4]) // exists is the state of the user and the account
      calls.forEach(c => c.mockRestore())
    })
  })

  it('refuses a token without a session id', async () => {
    const key = await parseSigningKey('K', 'mldsa44:' + Buffer.from(new Uint8Array(32).fill(7)).toString('base64'))
    const sign = (audience: string) => signJwt(key, { name: 'n', role: ROLE.superadmin, at: nowSeconds() + 5 }, { subject: 'x', audience, ttlSeconds: 60, jti: 'j' })
    store.set('mountos:refresh:j', 'x')
    expiry.set('mountos:refresh:j', Date.now() + 60_000)
    const headers = { authorization: `Bearer ${await sign('mountos/dashboard/session')}` }
    expect((await app.request('/api/v1/x', { headers })).status).toBe(401)
    const body = JSON.stringify({ refreshToken: await sign('mountos/dashboard/refresh') })
    expect((await app.request('/api/auth/refresh', { method: 'POST', body })).status).toBe(401)
  })

  it('refuses a refresh token that was stored after the revoke, for as long as the token lives', async () => {
    const authTime = nowSeconds()
    await dashboardAuth.revokeUserSessions(user.username!)
    refresh = await dashboardAuth.signRefreshToken(user, authTime)
    for (const hours of [25, 7 * 24 - 26]) {
      vi.setSystemTime(Date.now() + hours * 3600 * 1000)
      expect((await requests[0][1]()).status).toBe(401)
      expect((await requests[3][1]()).status).toBe(401)
    }
  })

  describe('a sign-in that waits for a second factor', () => {
    const post = async (path: string, body: object) => {
      const res = await app.request(`/api/auth/local/${path}`, { method: 'POST', body: JSON.stringify(body) })
      return { status: res.status, cookies: res.headers.getSetCookie(), body: await res.json() as Record<string, string> }
    }
    const secret = generateTotpSecret()
    const totp = (s: string) => new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(s) }).generate()
    const login = (password: string) => post('login', { email: 'e@example.com', password })
    const wait = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000)
    const reset = async () => {
      wait(1)
      expect((await post('password/reset', { token: 't', newPassword: 'new-password' })).status).toBe(200)
      wait(1)
      portalQueries.length = 0
    }
    const usedBackupCode = () => portalQueries.some(q => q.includes('portal_backup_codes SET used_at'))

    beforeEach(async () => {
      portalUser = {
        id: '3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c', email: 'e@example.com', name: 'n', role: ROLE.superadmin, status: 'active',
        password_hash: await hashPassword('old-password', 'x'), totp_secret_enc: encryptTotpSecret(secret, totpKey), totp_enabled_at: new Date(),
      }
    })

    it('ends at a password reset, and uses up no factor', async () => {
      const { challengeId } = (await login('old-password')).body
      expect(challengeId).toBeTruthy()
      await reset()
      for (const [path, body] of [
        ['mfa/verify', { code: totp(secret) }], ['mfa/verify', { code: 'BACKUP-CODE' }],
        ['mfa/passkey/options', {}], ['mfa/passkey/verify', { response: {} }],
      ] as const) {
        const res = await post(path, { challengeId, ...body })
        expect([path, res.status, res.cookies]).toEqual([path, 401, []])
      }
      expect([usedBackupCode(), passkeyChecks]).toEqual([false, 0])
    })

    it('ends at a password reset, and stores no authenticator', async () => {
      Object.assign(portalUser!, { totp_secret_enc: null, totp_enabled_at: null, totp_setup_required: true })
      const { setupToken, secretBase32 } = (await login('old-password')).body
      await reset()
      const res = await post('totp/setup/verify', { setupToken, code: totp(secretBase32) })
      expect([res.status, res.cookies]).toEqual([401, []])
      expect(portalQueries.some(q => q.includes('SET totp_secret_enc'))).toBe(false)
    })

    it('gives a session after the reset, with the time of the password check', async () => {
      await reset()
      const authTime = nowSeconds()
      const { challengeId } = (await login('new-password')).body
      wait(5)
      const res = await post('mfa/verify', { challengeId, code: totp(secret) })
      expect(res.status).toBe(200)
      expect(JSON.parse(Buffer.from(res.body.token.split('.')[1], 'base64url').toString()).at).toBe(authTime)
    })
  })

  it('accepts a refresh token once', async () => {
    const send = requests[0][1]
    expect((await Promise.all([send(), send()])).map(r => r.status).sort()).toEqual([200, 401])
  })
})
