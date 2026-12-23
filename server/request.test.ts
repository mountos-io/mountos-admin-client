import { readFileSync } from 'node:fs'
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi, type MockInstance } from 'vitest'
import { Hono } from 'hono'
import { Cap, ROLE } from './types'

const sent: { url: URL; init: RequestInit }[] = []
let app: Hono
let role: string

const REFUSED = [
  '/api/v1/volumes/x%5C..%5C..%5Caccounts/list',
  '/api/v1/volumes/x%5C..%5C5%5Cquota',
  '/api/v1/audit-logs%5Clist',
  '/api/v1/volumes/5%5Cedit',
  '/api/v1/volumes/5/quo%09ta',
  '/api/v1/volumes/5/quo%0Ata',
  '/api/v1/volumes/5/quo%0Dta',
  '/api/v1/volumes/5%2Fquota',
  '/api/v1/volumes/x%2F..%2F5/quota',
  '/api/v1/volumes/5/%2571uota',
  '/api/v1/volumes/5/%71uota',
  '/api/v1/volumes/x%252e%252e/5',
  '/api/v1/volumes/%255C..%255Caccounts',
  '/api/v1/volumes/+5/quota',
  '/api/v1/volumes/-5',
  '/api/v1/volumes/5/quota/',
  '/api/v1/volumes//5/quota',
  '/api/v1//accounts/list',
  '/api/v1/volumes/5/quota%00',
  '/api/v1/volumes/5/quota%20',
  '/api/v1/volumes/5/quota%3Fa=1',
  '/api/v1/volumes/5/quota;a',
  '/api/v1/volumes/5?accountId=1&accountId=2',
  '/api/v1/volumes/5?accountId=1&%61ccountId=2',
  '/api/v1/volumes/5?accountId=1&ACCOUNTID=2',
]

let forgetActive: MockInstance

describe('the access checks and the request to appserv use one path and one query', () => {
  beforeAll(async () => {
    process.env.MOUNTOS_SDK_SIGNING_KEY = 'mldsa44:' + Buffer.from(new Uint8Array(32).fill(7)).toString('base64')
    process.env.DASHBOARD_USER_HMAC_KEY = 'k'.repeat(32)
    process.env.MOUNTOS_APPSERV_URL = 'http://appserv.test:8080'
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      sent.push({ url: new URL(url), init })
      return new Response(JSON.stringify({ status: 'success', data: { ok: true } }))
    })
    const [{ dashboardAuth }, { authz }, { proxy }, { requireCanonicalRequest }] = await Promise.all([
      import('./auth'), import('./authz'), import('./proxy'), import('./request'),
    ])
    forgetActive = vi.spyOn(dashboardAuth, 'forgetActive').mockResolvedValue()
    vi.spyOn(dashboardAuth, 'resolveCapabilities').mockImplementation(r => ({ volumes: r === ROLE.superadmin ? Cap.R | Cap.C | Cap.U : Cap.R | Cap.C, users: r === ROLE.superadmin ? 15 : 0 }) as never)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    app = new Hono()
    app.use('/api/v1/*', requireCanonicalRequest)
    app.use('/api/*', async (c, next) => {
      c.set('mountosUser' as never, { id: 'u', name: 'n', email: 'e', username: 'u', role, accountId: 1, userId: 2 } as never)
      await next()
    })
    app.use('/api/v1/*', authz)
    app.route('/', proxy)
  })
  beforeEach(() => { sent.length = 0 })
  afterAll(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

  for (const r of [ROLE.user, 'volume_viewer']) {
    it.each(REFUSED)(`refuses %s for the role ${r}`, async path => {
      role = r
      for (const method of ['GET', 'PUT', 'POST']) {
        const res = await app.request('http://dashboard.test' + path, { method })
        expect(res.status).toBe(400)
        expect(await res.json()).toEqual({ status: 'failure', message: 'invalid request path or query' })
      }
      expect(sent).toHaveLength(0)
    })

    // The URL parser of the client or of the request object already resolves
    // these, so the checks see the path that is sent. Appserv must get nothing.
    it.each(['/api/v1/volumes/../accounts/list', '/api/v1/volumes/%2e%2e/accounts/list', '/api/v1/volumes/5/x/%2E%2e/quota'])(
      `sends nothing for %s and the role ${r}`, async path => {
        role = r
        const res = await app.request('http://dashboard.test' + path, { method: 'PUT', body: '{"quotaLimit":0}' })
        expect(res.status).toBe(403)
        expect(sent).toHaveLength(0)
      })
  }

  it('sends the checked path and query, and none of the client headers', async () => {
    role = ROLE.user
    const res = await app.request('http://dashboard.test/api/v1/volumes/5/forks/dev-1.2/entry?path=%2Fa%20b%2Bc%3B&asOf=7', {
      headers: { 'X-HTTP-Method-Override': 'DELETE', 'X-Original-URL': '/api/v1/accounts/list' },
    })
    expect(res.status).toBe(200)
    expect(sent).toHaveLength(1)
    const { url, init } = sent[0]
    expect(url.origin + url.pathname).toBe('http://appserv.test:8080/api/v1/volumes/5/forks/dev-1.2/entry')
    expect([...url.searchParams]).toEqual([['path', '/a b+c;'], ['asOf', '7']])
    expect(init.method).toBe('GET')
    expect(Object.keys(init.headers as object).sort()).toEqual(['Authorization', 'X-MountOS-Dashboard-User'])
  })

  it('drops the cached state of a user after a deactivation and after nothing else', async () => {
    role = ROLE.superadmin
    await app.request('http://dashboard.test/api/v1/users/9')
    expect(forgetActive).not.toHaveBeenCalled()
    expect((await app.request('http://dashboard.test/api/v1/users/9/deactivate', { method: 'POST' })).status).toBe(200)
    expect(forgetActive.mock.calls).toEqual([['user', 9]])
  })

  it('accepts each id format of the API', async () => {
    role = ROLE.superadmin
    for (const id of ['5', 'BLK_4x7f000001-9100', 'META_6x20010db8000000000000000000000001-9200', '0190b2c8-7a4e-7c1d-8f00-0123456789ab', 'dev-1.2', '1.a-b', 'tmp_00000000000000ff']) {
      expect((await app.request(`http://dashboard.test/api/v1/volumes/${id}`)).status).toBe(200)
    }
    expect(sent).toHaveLength(7)
  })

  it('reads the account of a QUERY request from its body, as appserv does', async () => {
    role = ROLE.user
    const query = (body: string) => app.request('http://dashboard.test/api/v1/volumes/list?accountId=1', { method: 'QUERY', body })
    expect((await query('{"accountId":9}')).status).toBe(403)
    expect((await query('{"accountId":9} x')).status).toBe(400)
    // A list with no account in the body is refused, as a GET without the parameter.
    expect((await query('{}')).status).toBe(403)
    expect((await query('')).status).toBe(403)
    expect((await query('{"accountId":null}')).status).toBe(403)
    expect((await query('{"ACCOUNTID":9}')).status).toBe(403)
    expect((await query('{"account\u0049d":9}')).status).toBe(403)
    for (const value of ['[1]', '"1 "', '"0x1"', '"1e0"', 'true', '{"a":1}']) {
      expect((await query(`{"accountId":${value}}`)).status).toBe(403)
    }
    expect(sent).toHaveLength(0)
    expect((await query('{"accountId":1}')).status).toBe(200)
    expect(sent[0].init.body).toBe('{"accountId":1}')
  })

  it('sends the checked account of a user role with its exact name', async () => {
    role = ROLE.user
    for (const body of ['{"ACCOUNTID":1,"limit":5}', '{"AccountId":"1","limit":5}']) {
      expect((await app.request('http://dashboard.test/api/v1/volumes/list', { method: 'QUERY', body })).status).toBe(200)
    }
    expect(sent.map(s => s.init.body)).toEqual(Array(2).fill('{"limit":5,"accountId":1}'))
    sent.length = 0
    expect((await app.request('http://dashboard.test/api/v1/volumes/list?ACCOUNTID=1&limit=5')).status).toBe(200)
    expect(sent[0].url.search).toBe('?limit=5&accountId=1')
    expect((await app.request('http://dashboard.test/api/v1/volumes/list?ACCOUNTID=9')).status).toBe(403)
    expect(sent).toHaveLength(1)
  })

  // Appserv does not match these names, so the request has no account.
  it.each(['account\u0131d', 'account\u0130d', 'account_id', 'account-id'])('refuses a list with the name %s', async name => {
    role = ROLE.user
    for (const account of [1, 9]) {
      const query = `?${encodeURIComponent(name)}=${account}`
      expect((await app.request('http://dashboard.test/api/v1/volumes/list', { method: 'QUERY', body: JSON.stringify({ [name]: account }) })).status).toBe(403)
      expect((await app.request('http://dashboard.test/api/v1/volumes/list' + query)).status).toBe(403)
    }
    expect(sent).toHaveLength(0)
  })

  it.each([
    '{"accountId":1,"ACCOUNTID":9}',
    '{"kind":1,"\u212aind":2}',
    '{"name":"v","NAME":"w"}',
    '{"name":"v","expiry\u017feconds":1,"expirySeconds":2}',
    '{"retention":{"dataDays":1,"datadays":2}}',
    '{"list":[{"a":1,"A":2}]}',
    '{"name":"v"} {"name":"w"}',
    '{"id":9007199254740993}',
    '{"id":1e999}',
    '[]', 'null', '"x"', '{',
  ])('refuses the body %s for each role and method', async body => {
    for (const r of [ROLE.user, ROLE.superadmin]) {
      role = r
      for (const [method, path] of [['QUERY', 'volumes/list?accountId=1'], ['POST', 'volumes/create'], ['PUT', 'volumes/5/edit']]) {
        const res = await app.request('http://dashboard.test/api/v1/' + path, { method, body })
        expect(res.status).toBe(400)
      }
    }
    expect(sent).toHaveLength(0)
  })

  it('sends the checked object, and no body for an empty one', async () => {
    role = ROLE.superadmin
    const post = (body?: string) => app.request('http://dashboard.test/api/v1/volumes/5/lock', { method: 'POST', body })
    await post('{"a":1,"a":2, "quota":1152921504606847000,"f":0.25}')
    await post()
    await post(' ')
    expect(sent.map(s => s.init.body)).toEqual(['{"a":2,"quota":1152921504606847000,"f":0.25}', undefined, undefined])
  })

  it('refuses a method in another letter case or with no rule', async () => {
    role = ROLE.user
    for (const method of ['query', 'patch', 'PURGE']) {
      expect((await app.request('http://dashboard.test/api/v1/volumes/5/quota', { method })).status).toBe(403)
    }
    expect(sent).toHaveLength(0)
  })

  it('is the first middleware of the server that reads an API path', () => {
    const src = readFileSync('server/server.ts', 'utf8')
    const guard = src.indexOf("app.use('/api/v1/*', requireCanonicalRequest)")
    expect(guard).toBeGreaterThan(0)
    for (const later of ['app.use(logger())', 'app.use(metricsMiddleware)', "app.use('/api/*', auth)", 'createThrottle(providerThrottleConfig)', "app.use('/api/v1/*', authz)", "app.use('/api/*', stepUpMiddleware)", "app.route('/', proxy)"]) {
      expect(src.indexOf(later), later).toBeGreaterThan(guard)
    }
  })
})
