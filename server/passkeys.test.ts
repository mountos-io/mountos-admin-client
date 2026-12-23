// @vitest-environment node
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { Hono } from 'hono'
import { serve } from '@hono/node-server'
import Redis from 'ioredis'
import * as OTPAuth from 'otpauth'
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'
import { isoCBOR } from '@simplewebauthn/server/helpers'
import { dashboardAuth, nowSeconds, SessionRevokeError } from './auth'
import { limitBody, MAX_BODY } from './bodylimit'
import { handleError } from './errors'
import { auth } from './middleware'
import { createPasskeyRoutes } from './passkeyroutes'
import { createRevokeRoute, createSessionRoutes } from './sessionroutes'
import { createRateLimiter, RATE_LIMIT_RULES } from './ratelimit'
import { createStepUpMiddleware } from './stepup'
import { WebAuthnManager } from './webauthn'
import { createLocalAuthRoutes } from './localauth/routes'
import { encryptTotpSecret, generateTotpSecret, hashBackupCode, hashPassword } from './localauth/crypto'
import { verifyNewTotp } from './localauth/factor'
import { PortalStore } from './localauth/store'
import { ROLE, type AdminUser, type StoredCredential } from './types'
import { parseSigningKey, parseVerifyKey } from '../src/lib/core/auth/jwt-keys'

let portalRow: Record<string, unknown> | undefined // the one row of portal_users
let backupHash = ''
let writes: string[] = [] // the changes of portal_users
const portalQuery = async (sql: string, args: unknown[] = []) => {
  if (sql.includes('SET totp_secret_enc')) await beforeRotation()
  if (sql.includes('UPDATE portal_users')) writes.push(sql)
  if (sql.includes('UPDATE portal_backup_codes')) {
    const ok = args[1] === backupHash
    if (ok) backupHash = ''
    return { rows: ok ? [{ id: 'c' }] : [] }
  }
  return { rows: sql.includes('FROM portal_users') && portalRow && (args[0] === portalRow.id || args[0] === portalRow.email) ? [portalRow] : [] }
}
let beforeRotation = async () => {}
let transaction: string[] = [] // the statements of the last pool client
const connect = async () => {
  transaction = []
  return { release: () => {}, query: (sql: string, args?: unknown[]) => { transaction.push(sql.trim().split(' ').slice(0, 3).join(' ')); return portalQuery(sql, args) } }
}
const pool = { query: portalQuery, connect } as never
vi.mock('./localauth/db', () => ({ initPortalDb: () => pool, portalDb: () => pool }))
const sendReset = vi.hoisted(() => vi.fn(async (_to: string, _name: string, _url: string) => {}))
vi.mock('./localauth/email', () => ({ initEmailSender: async () => {}, sendPasswordResetEmail: sendReset }))

const ORIGIN = 'http://localhost:5173'
const sha256 = (b: string | Buffer) => createHash('sha256').update(b).digest()

// An authenticator in software: it makes one key and answers the two ceremonies.
class Authenticator {
  readonly id = randomBytes(16).toString('base64url')
  private key: KeyObject
  private x: Buffer
  private y: Buffer
  private counter = 0
  constructor() {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const jwk = publicKey.export({ format: 'jwk' })
    this.key = privateKey
    this.x = Buffer.from(jwk.x!, 'base64url')
    this.y = Buffer.from(jwk.y!, 'base64url')
  }
  private data(flags: number, rest = Buffer.alloc(0)) {
    const counter = Buffer.alloc(4)
    counter.writeUInt32BE(++this.counter)
    return Buffer.concat([sha256('localhost'), Buffer.from([flags]), counter, rest])
  }
  private client = (type: string, challenge: string) => Buffer.from(JSON.stringify({ type, challenge, origin: ORIGIN, crossOrigin: false }))
  create(challenge: string) {
    const id = Buffer.from(this.id, 'base64url')
    const cose = Buffer.from(isoCBOR.encode(new Map<number, number | Uint8Array>([[1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(this.x)], [-3, new Uint8Array(this.y)]])))
    const authData = this.data(0x41, Buffer.concat([Buffer.alloc(16), Buffer.from([0, id.length]), id, cose]))
    const attestation = isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)]]) as never)
    return { id: this.id, rawId: this.id, type: 'public-key', clientExtensionResults: {}, response: {
      clientDataJSON: this.client('webauthn.create', challenge).toString('base64url'),
      attestationObject: Buffer.from(attestation).toString('base64url'),
    } }
  }
  get(challenge: string) {
    const client = this.client('webauthn.get', challenge)
    const authData = this.data(0x01)
    return { id: this.id, rawId: this.id, type: 'public-key', clientExtensionResults: {}, response: {
      clientDataJSON: client.toString('base64url'),
      authenticatorData: authData.toString('base64url'),
      signature: sign('sha256', Buffer.concat([authData, sha256(client)]), this.key).toString('base64url'),
    } }
  }
}

const hasRedis = spawnSync('redis-server', ['--version']).status === 0

// The rules live in Redis scripts, so the tests use a private Redis server on a socket.
describe.skipIf(!hasRedis)('passkeys', () => {
  let server: ChildProcess
  let redis: Redis
  let manager: WebAuthnManager
  let app: Hono
  const totpKey = Buffer.alloc(32, 1).toString('base64')
  const totpSecret = generateTotpSecret()
  const totp = (secret = totpSecret) => new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate()
  const provider: AdminUser = { id: 'sub-1', name: 'p', role: ROLE.l1admin, username: 'prov' }
  const portal: AdminUser = { id: '3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c', name: 'n', role: ROLE.superadmin, username: 'local:3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c' }
  const root: AdminUser = { id: 'root', name: 'r', role: ROLE.superadmin, username: 'root' }
  const OLD = 301

  const send = async (user: AdminUser, path: string, body: object = {}, { age = OLD, token = '', method = 'POST' } = {}) => {
    const session = await dashboardAuth.signSessionToken(user, nowSeconds() - age)
    const res = await app.request(path, {
      method, body: JSON.stringify(body),
      headers: { authorization: `Bearer ${session}`, ...(token && { 'X-StepUp-Token': token }) },
    })
    return { status: res.status, body: await res.json() as Record<string, any> }
  }
  const options = (user: AdminUser, body?: object, opts?: { age?: number; token?: string }) => send(user, '/api/webauthn/register/options', body, opts)
  const remove = (user: AdminUser, key: Authenticator, body?: object, opts?: { age?: number; token?: string }) =>
    send(user, `/api/webauthn/credentials/${key.id}`, body, { ...opts, method: 'DELETE' })
  const verify = (user: AdminUser, response: object) => send(user, '/api/webauthn/register/verify', { response })
  const enroll = async (user: AdminUser, opts?: { age?: number; token?: string }) => {
    const key = new Authenticator()
    const { status, body } = await options(user, {}, opts)
    expect(status).toBe(200)
    expect((await verify(user, key.create(body.challenge))).status).toBe(200)
    return key
  }
  const stepUp = async (user: AdminUser, key: Authenticator, purpose?: string) => {
    const { body } = await send(user, '/api/webauthn/authenticate/options')
    const res = await send(user, '/api/webauthn/authenticate/verify', { response: key.get(body.challenge), purpose })
    expect(res.status).toBe(200)
    return res.body.stepUpToken as string
  }
  const count = async (user: AdminUser) => (await manager.listCredentials(user.id)).length
  const stored = (id: string): StoredCredential => ({ id, publicKey: 'k', counter: 0, transports: [], label: 'l', createdAt: 'c', lastUsedAt: 'u' })
  const fill = async (user: AdminUser, n: number) => { for (let i = 0; i < n; i++) await manager.addCredential(user.id, stored(`c${i}`), true, { authTime: 0, sessionId: '' }) }

  beforeAll(async () => {
    const socket = join(mkdtempSync(join(tmpdir(), 'passkeys-')), 's')
    server = spawn('redis-server', ['--port', '0', '--unixsocket', socket, '--save', '', '--appendonly', 'no'], { stdio: 'ignore' })
    redis = new Redis({ path: socket, retryStrategy: () => 50, maxRetriesPerRequest: null })
    redis.on('error', () => {}) // the server is not up yet
    await redis.ping()
    const seed = new Uint8Array(32).fill(7)
    Object.assign(dashboardAuth as object, {
      sessionKey: await parseSigningKey('K', 'mldsa44:' + Buffer.from(seed).toString('base64')),
      sessionPub: await parseVerifyKey('V', Buffer.from(ml_dsa44.keygen(seed).publicKey).toString('base64')),
      redis,
    })
    for (const name of ['DATABASE_URL', 'PASSWORD_PEPPER', 'APP_URL']) vi.stubEnv(`MOUNTOS_PORTAL_${name}`, 'x')
    vi.stubEnv('MOUNTOS_PORTAL_TOTP_ENC_KEY', totpKey)
    vi.stubEnv('EMAIL_PROVIDER', 'x')
    vi.stubEnv('EMAIL_FROM', 'x')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    manager = new WebAuthnManager(redis, { rpId: 'localhost', rpName: 'x', origin: ORIGIN })
    const gate = createStepUpMiddleware(manager)
    app = new Hono()
    app.onError(handleError)
    app.use(limitBody)
    app.route('/', createSessionRoutes({ webauthnManager: manager }))
    app.route('/', await createLocalAuthRoutes({ webauthnManager: manager, stepUp: gate }))
    app.use('/api/*', auth)
    app.route('/', createPasskeyRoutes({ webauthnManager: manager, portal: { store: new PortalStore(pool), cfg: { totpEncKey: totpKey, passwordPepper: 'x' } as never } }))
    app.use('/api/*', gate)
    app.route('/', createRevokeRoute(manager, true))
  })

  afterAll(async () => {
    redis?.disconnect()
    server?.kill()
  })

  beforeEach(async () => {
    await redis.flushall()
    writes = []
    backupHash = hashBackupCode('BACKUP', 'x')
    portalRow = {
      id: portal.id, email: 'e@example.com', name: 'n', role: ROLE.superadmin, status: 'active',
      totp_secret_enc: encryptTotpSecret(totpSecret, totpKey), totp_enabled_at: new Date(),
    }
  })

  it('the first passkey needs no proof, and it works for a step-up', async () => {
    const key = await enroll(provider)
    expect(await stepUp(provider, key)).toBeTruthy()
  })

  it('a further passkey needs a proof', async () => {
    await enroll(provider)
    const res = await options(provider)
    expect([res.status, res.body.status, res.body.codeAllowed]).toEqual([403, 'passkey-proof-required', false])
    await enroll(provider, { age: 290 })
    expect(await count(provider)).toBe(2)
  })

  it('a step-up token proves one registration of its own user, and nothing else', async () => {
    const key = await enroll(provider)
    const general = await stepUp(provider, key)
    expect((await options(provider, {}, { token: general })).status).toBe(403)
    const token = await stepUp(provider, key, 'register')
    await enroll(root)
    expect((await options(root, {}, { token })).status).toBe(403)
    expect((await send(provider, '/api/auth/revoke-user', {}, { token })).body.status).toBe('step-up-invalid')
    expect((await options(provider, {}, { token })).status).toBe(200)
    expect((await options(provider, {}, { token })).status).toBe(403)
  })

  it('a removal of a passkey needs a proof, and an admin without an authenticator can give one', async () => {
    const [first, second, third] = [await enroll(provider), await enroll(provider, { age: 0 }), await enroll(provider, { age: 0 })]
    const res = await remove(provider, first, { code: 'x' })
    expect([res.status, res.body.status, res.body.codeAllowed]).toEqual([403, 'passkey-proof-required', false])
    for (const purpose of [undefined, 'register', 'x']) {
      expect((await remove(provider, first, {}, { token: await stepUp(provider, second, purpose) })).status).toBe(403)
    }
    await enroll(root)
    const token = await stepUp(provider, second, 'remove')
    expect((await options(provider, {}, { token })).status).toBe(403)
    expect((await send(provider, '/api/auth/revoke-user', {}, { token })).body.status).toBe('step-up-invalid')
    expect((await remove(root, first, {}, { token })).status).toBe(404) // a passkey of another user
    expect(await count(provider)).toBe(3)
    expect((await remove(provider, first, {}, { token })).status).toBe(200)
    expect((await remove(provider, second, {}, { token })).status).toBe(403)
    expect((await remove(provider, second, {}, { age: 290 })).status).toBe(200)
    expect((await remove(provider, second)).status).toBe(404)
    expect((await manager.listCredentials(provider.id)).map(c => c.id)).toEqual([third.id])
    expect((await remove(provider, third, {}, { token: await stepUp(provider, third, 'remove') })).status).toBe(200)
  })

  it('an authenticator code and a backup code are a proof for the removal of a passkey', async () => {
    const keys = [await enroll(portal), await enroll(portal, { age: 0 })]
    const res = await remove(portal, keys[0])
    expect([res.status, res.body.codeAllowed, res.body.message]).toEqual([403, true, 'Confirm your identity to remove this passkey.'])
    expect((await remove(portal, keys[0], { code: 'wrong' })).status).toBe(403)
    expect((await remove(portal, keys[0], { code: totp() })).status).toBe(200)
    expect((await remove(portal, keys[1], { code: 'BACKUP' })).status).toBe(200)
    expect(await count(portal)).toBe(0)
  })

  it('an authenticator code and a backup code are a proof, and a backup code works once', async () => {
    await enroll(portal)
    expect((await options(portal)).body.codeAllowed).toBe(true)
    expect((await options(portal, { code: 'wrong' })).status).toBe(403)
    expect((await options(portal, { code: totp() })).status).toBe(200)
    expect((await options(portal, { code: 'BACKUP' })).status).toBe(200)
    expect((await options(portal, { code: 'BACKUP' })).status).toBe(403)
    expect((await options(provider, { code: totp() })).status).toBe(200) // no passkey, so no proof
  })

  it('verify accepts no challenge of the authenticate route and no registration without a proof', async () => {
    const early = (await options(provider)).body.challenge // from the time with no passkey
    await manager.addCredential(provider.id, stored('c'), false, { authTime: 0, sessionId: '' })
    expect((await verify(provider, new Authenticator().create(early))).status).toBe(409)
    const { challenge } = (await send(provider, '/api/webauthn/authenticate/options')).body
    expect((await verify(provider, new Authenticator().create(challenge))).status).toBe(400)
    expect(await count(provider)).toBe(1)
  })

  it('a refresh does not make the sign-in fresh', async () => {
    await enroll(provider)
    const refreshToken = await dashboardAuth.signRefreshToken(provider, nowSeconds() - OLD)
    const renewed = await (await app.request('/api/auth/refresh', { method: 'POST', body: JSON.stringify({ refreshToken }) })).json() as { token: string }
    const res = await app.request('/api/webauthn/register/options', { method: 'POST', headers: { authorization: `Bearer ${renewed.token}` } })
    expect(res.status).toBe(403)
  })

  it('a first authenticator of a user who has a passkey needs the passkey', async () => {
    Object.assign(portalRow!, { totp_secret_enc: null, totp_enabled_at: null })
    const start = (token?: string) => send(portal, '/api/auth/local/totp/enroll/start', {}, { token })
    expect((await start()).status).toBe(200)
    const key = await enroll(portal)
    expect([(await start()).status, (await start(await stepUp(portal, key))).status]).toEqual([403, 200])
  })

  it('a failed read of the passkeys refuses the registration', async () => {
    const list = vi.spyOn(redis, 'get').mockImplementation(async (key) => {
      if (String(key).includes('creds')) throw new Error('down')
      return null
    })
    const res = await options(provider)
    list.mockRestore()
    expect(res.status).toBe(500)
    expect(await redis.keys('mountos:webauthn:register:*')).toEqual([])
  })

  it('a fifth passkey is refused and none is removed', async () => {
    await fill(provider, 3)
    const late = (await options(provider, {}, { age: 0 })).body.challenge
    const add = (id: string) => manager.addCredential(provider.id, stored(id), true, { authTime: 0, sessionId: '' }).then(() => 'added', (e: Error) => e.message)
    expect((await Promise.all([add('x'), add('y')])).sort()).toEqual(['added', 'passkey limit reached'])
    for (const res of [await verify(provider, new Authenticator().create(late)), await options(provider, {}, { age: 0 })]) {
      expect([res.status, res.body.message]).toEqual([409, 'You have 4 passkeys, which is the limit. Remove one first.'])
    }
    expect((await manager.listCredentials(provider.id)).map(c => c.id).slice(0, 3)).toEqual(['c0', 'c1', 'c2'])
    expect(await count(provider)).toBe(4)
  })

  it.each([
    ['portal', portal, { email: ' E@example.com ' }],
    ['provider', provider, { username: 'prov' }],
  ])('a superadmin removes the passkeys of a %s admin with a step-up, and its sessions end', async (_, target, body) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await enroll(target)
    const key = await enroll(root)
    const remove = (user: AdminUser, token?: string) => send(user, '/api/auth/remove-passkeys', body, { token })
    expect((await remove(root)).body.status).toBe('step-up-required')
    expect(await count(target)).toBe(1)
    expect(await remove(root, await stepUp(root, key))).toMatchObject({ status: 200, body: { removed: 1 } })
    expect([await count(target), await count(root)]).toEqual([0, 1])
    expect(log.mock.calls.flat().join()).toBe(`audit: admin root removed 1 passkeys of admin ${target.id} and ended its sessions`)
    expect((await options(target)).status).toBe(401)
    log.mockRestore()
  })

  describe('codes', () => {
    const local = (path: string, body: object) => send(portal, `/api/auth/local/${path}`, body)
    const login = (password: string) => local('login', { email: 'e@example.com', password })
    const wrong = () => options(portal, { code: 'wrong' })
    const LIMIT = 'Too many wrong codes. No code is accepted for up to 15 minutes.'
    beforeEach(async () => { portalRow!.password_hash = await hashPassword('pw', 'x') })
    afterEach(() => { vi.useRealTimers() })

    it('five wrong codes over all routes of a session stop its codes for 15 minutes, and not the sign-in or another proof', async () => {
      const key = await enroll(portal)
      const { challengeId } = (await login('pw')).body
      expect((await local('totp/enroll/start', { currentCode: 'BACKUP' })).status).toBe(200)
      const routes = (code: string) => [
        () => options(portal, { code }),
        () => remove(portal, key, { code }),
        () => local('totp/backup-codes/regenerate', { currentCode: code }),
        () => local('totp/enroll/verify', { code }),
        () => local('totp/enroll/start', { currentCode: code }),
      ]
      const statuses = []
      for (const route of routes('wrong')) statuses.push((await route()).status)
      expect(statuses).toEqual([403, 403, 403, 401, 403])
      expect(await redis.ttl(`mountos:localauth:wrongcodes:session:${portal.id}`)).toBeGreaterThan(890)
      for (const route of routes(totp())) {
        const { status, body } = await route()
        expect([status, body.message.slice(0, LIMIT.length)]).toEqual([429, LIMIT])
      }
      expect((await local('mfa/verify', { challengeId, code: totp() })).status).toBe(200)
      expect((await options(portal, {}, { token: await stepUp(portal, key, 'register') })).status).toBe(200)
      expect((await options(portal, {}, { age: 0 })).status).toBe(200)
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 15 * 60_000 })
      expect((await options(portal, { code: totp() })).status).toBe(200)
    })

    it('five wrong codes at a sign-in stop the codes of the sign-in', async () => {
      const { challengeId } = (await login('pw')).body
      for (let i = 0; i < 5; i++) expect((await local('mfa/verify', { challengeId, code: 'wrong' })).status).toBe(401)
      expect((await local('mfa/verify', { challengeId, code: totp() })).status).toBe(429)
    })

    it('a rotation gives the new backup codes when Redis fails after it, and changes nothing when Redis fails before it', async () => {
      await local('totp/enroll/start', { currentCode: 'BACKUP' })
      const pending = await redis.get(`mountos:localauth:enroll:${portal.id}`)
      const code = totp(JSON.parse(pending!).secretBase32)
      const revoke = vi.spyOn(dashboardAuth, 'revokeUserSessions').mockRejectedValue(new SessionRevokeError('down'))
      expect([(await local('totp/enroll/verify', { code })).status, writes]).toEqual([503, []])
      revoke.mockRestore()
      await redis.del(`mountos:localauth:usedcode:${portal.id}:${code}`)
      const down = () => writes.length > 0 ? Promise.reject(new Error('down')) : undefined
      const set = redis.set.bind(redis) as (...args: unknown[]) => Promise<never>
      const run = redis.eval.bind(redis) as (...args: unknown[]) => Promise<never>
      const del = redis.del.bind(redis) as (...args: unknown[]) => Promise<never>
      const spies = [
        vi.spyOn(redis, 'set').mockImplementation(((...args: unknown[]) => down() ?? set(...args)) as never),
        vi.spyOn(redis, 'eval').mockImplementation(((...args: unknown[]) => down() ?? run(...args)) as never),
        vi.spyOn(redis, 'del').mockImplementation(((...args: unknown[]) => down() ?? del(...args)) as never),
      ]
      const res = await local('totp/enroll/verify', { code })
      spies.forEach(s => s.mockRestore())
      expect([res.status, res.body.backupCodes?.length, res.body.token]).toEqual([200, 10, undefined])
      expect(res.body.warning).toContain('may still be open')
      expect((await options(portal)).status).toBe(401)
    })

    it('a rotation ends a sign-in that used the old authenticator before the change, and gives the caller a new session', async () => {
      const { secretBase32 } = (await local('totp/enroll/start', { currentCode: 'BACKUP' })).body
      const status = async (token: string) =>
        (await app.request('/api/auth/local/totp/status', { headers: { authorization: `Bearer ${token}` } })).status
      let old = ''
      beforeRotation = async () => {
        beforeRotation = async () => {}
        await new Promise(r => setTimeout(r, 1100)) // later than the second of the first revoke
        old = (await local('mfa/verify', { challengeId: (await login('pw')).body.challengeId, code: totp() })).body.token
        expect(await status(old)).toBe(200)
      }
      const res = await local('totp/enroll/verify', { code: totp(secretBase32) })
      expect([res.status, res.body.backupCodes.length, res.body.warning]).toEqual([200, 10, undefined])
      expect([await status(old), await status(res.body.token)]).toEqual([401, 200])
      expect(transaction).toEqual(['BEGIN', 'UPDATE portal_users SET', 'DELETE FROM portal_backup_codes', 'INSERT INTO portal_backup_codes', 'COMMIT'])
    })

    // The rotation makes four revokes: two session names before the change and two after it.
    const revokeCaller = (revoke: (name: string) => Promise<unknown>) => revoke(portal.username!)
    it.each<[string, number, number, (revoke: (name: string) => Promise<unknown>) => unknown]>([
      ['a revoke by another person before its first revoke', 0, 401, revokeCaller],
      ['a revoke by another person before the change', 2, 200, revokeCaller],
      ['a revoke by another person after its last revoke', 4, 200, revokeCaller],
      ['a mark that has no tag after its last revoke', 4, 200, () => redis.set(`mountos:revoked:${portal.username}`, '5')],
      ['a deactivation', 4, 200, () => { portalRow!.status = 'disabled' }],
      ['a role change', 4, 200, () => { portalRow!.role = ROLE.l2admin }],
      ['a password change', 4, 200, () => { portalRow!.password_hash = 'other' }],
    ])('%s leaves the caller of a rotation without a session', async (_, moment, status, act) => {
      const { secretBase32 } = (await local('totp/enroll/start', { currentCode: 'BACKUP' })).body
      const revoke = dashboardAuth.revokeUserSessions.bind(dashboardAuth)
      const other = async () => act(revoke)
      let done = 0
      let first: Promise<unknown> | undefined
      const spy = vi.spyOn(dashboardAuth, 'revokeUserSessions').mockImplementation(async (name, tag) => {
        if (moment === 0) await (first ??= other())
        const result = await revoke(name, tag)
        if (++done === moment) await other()
        return result
      })
      const res = await local('totp/enroll/verify', { code: totp(secretBase32) })
      spy.mockRestore()
      expect([res.status, res.body.token, res.body.backupCodes?.length, writes.length]).toEqual(status === 200 ? [200, undefined, 10, 1] : [401, undefined, undefined, 0])
    })

    it.each([
      ['before the checks for the new tokens', () => vi.spyOn(dashboardAuth, 'revokeMark'), false],
      ['after these checks', () => vi.spyOn(manager, 'setAdminOwner'), true],
    ] as const)('a sign-out during a rotation, %s, leaves no valid session', async (_, spyOn, given) => {
      const { secretBase32 } = (await local('totp/enroll/start', { currentCode: 'BACKUP' })).body
      const headers = { authorization: `Bearer ${await dashboardAuth.signSessionToken(portal, nowSeconds() - OLD)}` }
      const post = (path: string, body: object) => app.request(path, { method: 'POST', headers, body: JSON.stringify(body) })
      const spy = spyOn() as unknown as MockInstance<(...args: unknown[]) => Promise<unknown>>
      const run = spy.getMockImplementation()!
      spy.mockImplementationOnce(async function (this: unknown, ...args: unknown[]) {
        expect((await post('/api/auth/logout', {})).status).toBe(200)
        return run.apply(this, args)
      })
      const res = await post('/api/auth/local/totp/enroll/verify', { code: totp(secretBase32) })
      spy.mockRestore()
      const { token, refreshToken, backupCodes } = await res.json() as { token?: string; refreshToken?: string; backupCodes: string[] }
      expect([res.status, backupCodes.length, !!token]).toEqual([200, 10, given])
      if (!given) return
      expect((await app.request('/api/me', { headers: { authorization: `Bearer ${token}` } })).status).toBe(401)
      await expect(dashboardAuth.renewSession(refreshToken!)).rejects.toThrow('session revoked')
    })

    it('a correct backup code is accepted when the removal of its try fails', async () => {
      await enroll(portal)
      const down = vi.spyOn(redis, 'zrem').mockRejectedValue(new Error('down'))
      const res = await options(portal, { code: 'BACKUP' })
      down.mockRestore()
      expect(res.status).toBe(200)
    })

    it('a sign-in goes on without the owner record, and the next one writes it', async () => {
      const signIn = async () => (await local('mfa/verify', { challengeId: (await login('pw')).body.challengeId, code: backupHash ? 'BACKUP' : totp() })).status
      const down = vi.spyOn(manager, 'setAdminOwner').mockRejectedValue(new Error('down'))
      expect(await signIn()).toBe(200)
      down.mockRestore()
      expect(await manager.adminOwner(portal.username!)).toBeNull()
      expect(await signIn()).toBe(200)
      expect(await manager.adminOwner(portal.username!)).toBe(portal.id)
    })

    it('parallel tries do not pass the limit', async () => {
      await enroll(portal)
      const statuses = (await Promise.all(Array.from({ length: 20 }, wrong))).map(r => r.status)
      expect([statuses.filter(s => s === 403).length, statuses.filter(s => s === 429).length]).toEqual([5, 15])
    })

    it('a correct code does not count', async () => {
      await enroll(portal)
      for (let i = 0; i < 4; i++) await wrong()
      expect((await options(portal, { code: totp() })).status).toBe(200)
      expect((await options(portal, { code: 'BACKUP' })).status).toBe(200)
      expect([(await wrong()).status, (await wrong()).status]).toEqual([403, 429])
    })

    it('an authenticator code works once', async () => {
      await enroll(portal)
      const code = totp()
      expect((await Promise.all([options(portal, { code }), options(portal, { code })])).map(r => r.status).sort()).toEqual([200, 403])
      const { challengeId } = (await login('pw')).body
      expect((await local('mfa/verify', { challengeId, code })).status).toBe(401)
    })

    it('a Redis error refuses the code and uses up no backup code', async () => {
      await enroll(portal)
      const down = vi.spyOn(redis, 'eval').mockRejectedValue(new Error('down'))
      const res = await options(portal, { code: 'BACKUP' })
      down.mockRestore()
      expect([res.status, backupHash !== '']).toEqual([500, true])
    })

    it('a person without the password cannot use up the tries of a sign-in', async () => {
      for (let i = 0; i < 6; i++) {
        expect((await login('bad')).status).toBe(401)
        expect((await local('mfa/verify', { challengeId: 'x', code: 'wrong' })).status).toBe(401)
      }
      const { challengeId } = (await login('pw')).body
      expect((await local('mfa/verify', { challengeId, code: totp() })).status).toBe(200)
      expect(await manager.adminOwner(portal.username!)).toBe(portal.id)
    })

    it('an authenticator setup from before the first passkey needs a new start with the passkey', async () => {
      Object.assign(portalRow!, { totp_secret_enc: null, totp_enabled_at: null, totp_setup_required: true })
      const start = async (token?: string) => (await send(portal, '/api/auth/local/totp/enroll/start', {}, { token })).body.secretBase32
      const setup = (await login('pw')).body
      const early = await start()
      const key = await enroll(portal)
      expect((await local('totp/enroll/verify', { code: totp(early) })).status).toBe(403)
      expect((await local('totp/setup/verify', { setupToken: setup.setupToken, code: totp(setup.secretBase32) })).status).toBe(401)
      expect(writes).toEqual([])
      const proven = await start(await stepUp(portal, key))
      expect((await local('totp/enroll/verify', { code: totp(proven) })).status).toBe(200)
      expect(writes.length).toBe(1)
    })
  })

  it('a passkey sign-in during the removal of the passkeys does not keep its session', async () => {
    portalRow!.password_hash = await hashPassword('pw', 'x')
    const key = await enroll(portal)
    const rootKey = await enroll(root)
    const token = await stepUp(root, rootKey)
    const local = (path: string, body: object) => send(portal, `/api/auth/local/${path}`, body)
    const status = async (session: string) =>
      (await app.request('/api/auth/local/totp/status', { headers: { authorization: `Bearer ${session}` } })).status
    const remove = manager.deleteAllCredentials.bind(manager)
    let session = ''
    const spy = vi.spyOn(manager, 'deleteAllCredentials').mockImplementation(async (id) => {
      await new Promise(r => setTimeout(r, 1100)) // later than the second of the first revoke
      const { challengeId } = (await local('login', { email: 'e@example.com', password: 'pw' })).body
      const { challenge } = (await local('mfa/passkey/options', { challengeId })).body
      session = (await local('mfa/passkey/verify', { challengeId, response: key.get(challenge) })).body.token
      expect(await status(session)).toBe(200)
      return remove(id)
    })
    const res = await send(root, '/api/auth/remove-passkeys', { email: 'e@example.com' }, { token })
    spy.mockRestore()
    expect([res.status, await count(portal), await status(session)]).toEqual([200, 0, 401])
  })

  const held = async (user: AdminUser, path: string, body: object, { method = 'POST', token = '' } = {}) => {
    const session = await dashboardAuth.signSessionToken(user, nowSeconds() - OLD)
    let revokes = 0
    const text = new TextEncoder().encode(JSON.stringify(body))
    // The first read of the body comes after the session check, because the size is in a header.
    const stream = new ReadableStream({
      async pull(controller) {
        revokes++
        await dashboardAuth.revokeUserSessions(user.username!)
        controller.enqueue(text)
        controller.close()
      },
    }, { highWaterMark: 0 })
    const res = await app.request(path, {
      method, body: stream, duplex: 'half',
      headers: { authorization: `Bearer ${session}`, 'Content-Length': String(text.length), ...(token && { 'X-StepUp-Token': token }) },
    } as RequestInit)
    await redis.del(`mountos:revoked:${user.username}`)
    return [res.status, revokes, (await res.json() as { message: string }).message]
  }
  const refused = [401, 1, 'session revoked, sign in again']

  it('a revoke while the body of a request is open stops each route that needs a session', async () => {
    // The routes that take no session. Each other route that is not a GET must refuse.
    const open = ['exchange', 'refresh', 'logout', 'local/login', 'local/mfa/verify', 'local/mfa/passkey/options',
      'local/mfa/passkey/verify', 'local/totp/setup/verify', 'local/password/forgot', 'local/password/reset', 'local/invite/accept']
      .map(path => `/api/auth/${path}`)
    const routes = new Map(app.routes.filter(r => !['ALL', 'GET'].includes(r.method) && !open.includes(r.path)).map(r => [`${r.method} ${r.path}`, r]))
    expect([...routes.keys()]).toEqual(expect.arrayContaining(['admin/role', 'invite/admin', 'invite/user', 'invite/resend']
      .map(path => `POST /api/auth/local/${path}`).concat('POST /api/auth/revoke-user', 'POST /api/auth/remove-passkeys')))
    for (const [name, { method, path }] of routes) {
      expect([name, ...await held(root, path, {}, { method })]).toEqual([name, ...refused])
    }
  })

  it('without a count, each check of a secret is refused before it starts, and the other paths work', async () => {
    const find = vi.spyOn(PortalStore.prototype, 'findByEmail')
    const limited = new Hono()
    limited.use(createRateLimiter({ eval: async () => { throw new Error('Command timed out') } } as never, {
      rules: RATE_LIMIT_RULES,
      providerRules: [{ prefix: '/api/auth/local/login', limit: 99, window: 1 }],
    }))
    limited.route('/', app)
    const ask = async (path: string, body?: object) => {
      const res = await limited.request(path, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      return [res.status, await res.text()]
    }
    const answer = [503, JSON.stringify({ status: 'failure', message: 'the service does not answer, try again' })]
    const paths = app.routes.filter(r => r.method === 'POST' && /^\/api\/(webauthn|auth\/(exchange|local\/(?!admin)))/.test(r.path)).map(r => r.path)
    expect(paths.length).toBeGreaterThan(15)
    for (const path of paths) expect([path, ...await ask(path, {})]).toEqual([path, ...answer])
    for (const email of ['e@example.com', 'unknown@example.com']) {
      expect(await ask('/api/auth/local/login', { email, password: 'pw' })).toEqual(answer)
      expect(await ask('/api/auth/local/password/forgot', { email })).toEqual(answer)
    }
    expect(find).not.toHaveBeenCalled()
    find.mockRestore()
    expect((await ask('/api/auth/local/config'))[0]).toBe(200)
    expect((await ask('/api/me'))[0]).toBe(401)
    expect((await ask('/api/auth/logout', {}))[0]).not.toBe(503)
  })

  it('a password reset request has the same answer for each address, also when a step for an account fails or waits', async () => {
    const ask = async (email: string) => {
      const res = await app.request('/api/auth/local/password/forgot', { method: 'POST', body: JSON.stringify({ email }) })
      return [res.status, [...res.headers], await res.text()]
    }
    const unknown = await ask('unknown@example.com')
    expect([unknown[0], unknown[2]]).toEqual([200, '{"status":"ok"}'])
    expect(await ask('e@example.com')).toEqual(unknown)
    await vi.waitFor(() => expect(sendReset).toHaveBeenCalledWith('e@example.com', 'n', expect.stringMatching(/\/password\/reset\?token=./)))

    const never = new Promise<never>(() => {})
    const fail = async () => { throw new Error('refused for e@example.com') }
    for (const step of [
      vi.spyOn(PortalStore.prototype, 'lastTokenIssuedAt'), vi.spyOn(PortalStore.prototype, 'createToken'), sendReset,
    ] as MockInstance<() => Promise<never>>[]) {
      vi.mocked(console.error).mockClear()
      step.mockImplementationOnce(fail)
      expect(await ask('e@example.com')).toEqual(unknown)
      await vi.waitFor(() => expect(console.error).toHaveBeenCalledTimes(1))
      const log = vi.mocked(console.error).mock.calls.flat().join(' ')
      expect(log).toContain(`cannot send the password reset link for user ${portal.id}: Error: refused for (address)`)
      expect(log).not.toContain('e@example.com')
      step.mockImplementationOnce(() => never)
      expect(await ask('e@example.com')).toEqual(unknown)
    }
    vi.mocked(PortalStore.prototype.lastTokenIssuedAt).mockRestore()
    vi.mocked(PortalStore.prototype.createToken).mockRestore()
  })

  it('a sign-out while the body of a request is open stops the request', async () => {
    const key = await enroll(provider)
    const session = await dashboardAuth.signSessionToken(provider)
    const authorization = `Bearer ${session}`
    const text = new TextEncoder().encode('{}')
    const body = new ReadableStream({
      async pull(controller) {
        expect((await app.request('/api/auth/logout', { method: 'POST', headers: { authorization } })).status).toBe(200)
        controller.enqueue(text)
        controller.close()
      },
    }, { highWaterMark: 0 })
    const res = await app.request(`/api/webauthn/credentials/${key.id}`, {
      method: 'DELETE', body, duplex: 'half', headers: { authorization, 'Content-Length': String(text.length) },
    } as RequestInit)
    expect([res.status, await count(provider)]).toEqual([401, 1])
  })

  it('a registration that runs during a sign-out adds none', async () => {
    const authTime = nowSeconds()
    const { token, refreshToken } = await dashboardAuth.signTokens(provider, authTime)
    const post = (path: string, body: object) =>
      app.request(path, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) })
    const { challenge } = await (await post('/api/webauthn/register/options', {})).json() as { challenge: string }
    const add = manager.addCredential.bind(manager)
    const spy = vi.spyOn(manager, 'addCredential').mockImplementation(async (...args) => {
      expect((await post('/api/auth/logout', { refreshToken })).status).toBe(200)
      return add(...args)
    })
    const res = await post('/api/webauthn/register/verify', { response: new Authenticator().create(challenge) })
    spy.mockRestore()
    expect([res.status, await count(provider)]).toEqual([401, 0])
    expect((await post('/api/webauthn/register/options', {})).status).toBe(401)
  })

  it('a refresh token of an ended session is refused by Redis in the step that uses it up', async () => {
    const { token, refreshToken } = await dashboardAuth.signTokens(provider, nowSeconds())
    const active = vi.spyOn(dashboardAuth, 'requireActive').mockImplementationOnce(async () => {
      await dashboardAuth.endSessions([token])
      return undefined
    })
    await expect(dashboardAuth.renewSession(refreshToken)).rejects.toThrow('session revoked')
    active.mockRestore()
    const second = await dashboardAuth.signTokens(provider, nowSeconds())
    const [first, again] = await Promise.allSettled([1, 2].map(() => dashboardAuth.renewSession(second.refreshToken)))
    expect([first.status, again.status].sort()).toEqual(['fulfilled', 'rejected'])
    const ids = () => redis.smembers('mountos:user-refresh:prov')
    const before = (await ids()).length
    const next = (first.status === 'fulfilled' ? first : again as typeof first & { status: 'fulfilled' }).value.refreshToken
    expect((await dashboardAuth.renewSession(next)).user.username).toBe('prov')
    expect((await ids()).length).toBe(before)
    expect(await redis.ttl('mountos:user-refresh:prov')).toBeGreaterThan(dashboardAuth.refreshTTL - 60)
  })

  it('a command that ioredis sends two times uses a refresh token or a code one time, and gives no error', async () => {
    const twice = (method: 'eval' | 'set') => {
      const run = redis[method].bind(redis) as (...args: unknown[]) => Promise<never>
      return vi.spyOn(redis, method).mockImplementation((async (...args: unknown[]) => { await run(...args); return run(...args) }) as never)
    }
    const { refreshToken } = await dashboardAuth.signTokens(provider, nowSeconds())
    let spy = twice('eval')
    const renewed = await dashboardAuth.renewSession(refreshToken)
    await expect(dashboardAuth.renewSession(refreshToken)).rejects.toThrow('already consumed')
    spy.mockRestore()
    expect((await dashboardAuth.renewSession(renewed.refreshToken)).user.username).toBe('prov')

    spy = twice('set')
    const [secret, code] = [totpSecret, totp()]
    expect(await verifyNewTotp('session', 'u', secret, code)).toBe(true)
    expect(await verifyNewTotp('session', 'u', secret, code)).toBe(false)
    spy.mockRestore()
  })

  it('a revoke while the body of a request is open stops each change of a factor', async () => {
    const enrolled = { ...portalRow }
    Object.assign(portalRow!, { totp_secret_enc: null, totp_enabled_at: null })
    const { secretBase32 } = (await send(portal, '/api/auth/local/totp/enroll/start')).body
    expect(await held(portal, '/api/auth/local/totp/enroll/verify', { code: totp(secretBase32) })).toEqual(refused)
    portalRow = enrolled

    const { challenge } = (await options(portal)).body
    expect(await held(portal, '/api/webauthn/register/verify', { response: new Authenticator().create(challenge) })).toEqual(refused)
    expect(await count(portal)).toBe(0)

    const key = await enroll(portal)
    const [before] = await manager.listCredentials(portal.id)
    const token = await stepUp(root, await enroll(root))
    transaction = []
    expect(await held(portal, '/api/auth/local/totp/backup-codes/regenerate', { currentCode: totp() })).toEqual(refused)
    expect(await held(portal, `/api/webauthn/credentials/${key.id}`, { code: 'BACKUP' }, { method: 'DELETE' })).toEqual(refused)
    expect(await held(portal, `/api/webauthn/credentials/${key.id}`, { label: 'other' }, { method: 'PATCH' })).toEqual(refused)
    expect(await held(root, '/api/auth/remove-passkeys', { email: 'e@example.com' }, { token })).toEqual(refused)
    expect([await manager.listCredentials(portal.id), writes, transaction]).toEqual([[before], [], []])
  })

  it('a registration that runs during the removal of the passkeys adds none', async () => {
    const key = await enroll(portal)
    const token = await stepUp(root, await enroll(root))
    const { challenge } = (await options(portal, {}, { token: await stepUp(portal, key, 'register') })).body
    const add = manager.addCredential.bind(manager)
    const spy = vi.spyOn(manager, 'addCredential').mockImplementation(async (...args) => {
      expect((await send(root, '/api/auth/remove-passkeys', { email: 'e@example.com' }, { token })).status).toBe(200)
      return add(...args)
    })
    const res = await verify(portal, new Authenticator().create(challenge))
    spy.mockRestore()
    expect([res.status, res.body.message, await count(portal)]).toEqual([401, 'session revoked, sign in again', 0])
  })

  it('a body over the limit is refused with and without a session, also when it is chunked', async () => {
    const http = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
    try {
      await new Promise(r => http.once('listening', r))
      const { port } = http.address() as { port: number }
      const session = await dashboardAuth.signSessionToken(provider, nowSeconds() - OLD)
      const post = async (path: string, size: number, chunked: boolean) => {
        const body = Buffer.from(JSON.stringify({ email: 'x@example.com' }).padEnd(size))
        const res = await fetch(`http://127.0.0.1:${port}${path}`, {
          method: 'POST', headers: { authorization: `Bearer ${session}` },
          ...(chunked ? { duplex: 'half', body: new Blob([body]).stream() } : { body }),
        } as RequestInit)
        return [path, chunked, res.status, (await res.json() as { message?: string }).message]
      }
      for (const path of ['/api/webauthn/register/options', '/api/auth/local/password/forgot']) {
        for (const chunked of [false, true]) {
          expect(await post(path, MAX_BODY, chunked)).toEqual([path, chunked, 200, undefined])
          expect(await post(path, MAX_BODY + 1, chunked)).toEqual([path, chunked, 413, 'The request is too large. The limit is 2 MiB.'])
        }
      }
    } finally {
      http.close()
    }
  })

  it('the server limits the body before each route', () => {
    const source = readFileSync(new URL('./server.ts', import.meta.url), 'utf8')
    const limit = source.indexOf('app.use(limitBody)')
    expect(limit).toBeGreaterThan(0)
    expect(source.slice(0, limit)).not.toMatch(/app\.(route|get|post|put|patch|delete|all)\(/)
  })

  it('an admin at the limit is found by its session name', async () => {
    await fill(provider, 4)
    expect((await options(provider)).status).toBe(409)
    expect(await manager.adminOwner('prov')).toBe(provider.id)
  })

  it('a revoke keeps a plain time next to its tag, gives the mark that it replaced, and uses commands of Redis 6.0', async () => {
    const set = vi.spyOn(redis, 'set')
    const first = await dashboardAuth.revokeUserSessions('prov', 'a')
    const second = await dashboardAuth.revokeUserSessions('prov', 'b')
    expect([first.previous, second.previous]).toEqual([{ time: null, tag: null }, first.mark])
    expect(await redis.get('mountos:revoked:prov')).toMatch(/^\d+$/)
    expect(await dashboardAuth.revokeMark('prov')).toEqual({ time: second.mark.time, tag: 'b' })
    for (const key of ['revoked', 'revoke-tag']) expect(await redis.ttl(`mountos:${key}:prov`)).toBeGreaterThan(dashboardAuth.refreshTTL)
    for (const mark of ['', 'x', '1:a']) {
      await redis.set('mountos:revoked:prov', mark)
      await expect(dashboardAuth.refuseRevoked('prov', nowSeconds())).rejects.toThrow('session revoked')
    }
    set.mockClear()
    await dashboardAuth.revokeUserSessions('prov')
    expect(set).not.toHaveBeenCalled()
    set.mockRestore()
  })

  it('a revoke that Redis does not store fails, and changes nothing', async () => {
    const key = await enroll(root)
    await enroll(portal)
    const email = 'e@example.com'
    const calls: [string, object, string][] = []
    for (const [path, body] of [['remove-passkeys', { email }], ['revoke-user', { email }], ['local/admin/role', { email, role: ROLE.l1admin }]] as const) {
      calls.push([path, body, await stepUp(root, key)])
    }
    await redis.config('SET', 'maxmemory', '1') // Redis refuses each SET and accepts each DEL
    const results = []
    try {
      for (const [path, body, token] of calls) results.push(await send(root, `/api/auth/${path}`, body, { token }))
    } finally {
      await redis.config('SET', 'maxmemory', '0')
    }
    for (const res of results) expect(res).toEqual({ status: 503, body: { status: 'failure', message: 'cannot end the sessions of the user now, try again' } })
    expect([await count(portal), writes]).toEqual([1, []])
  })

  it('only a superadmin removes passkeys, and not its own', async () => {
    await enroll(portal)
    expect((await send({ ...root, role: ROLE.l1admin }, '/api/auth/remove-passkeys', { email: 'e@example.com' })).status).toBe(403)
    const key = await enroll(root)
    expect((await send(root, '/api/auth/remove-passkeys', { username: 'root' }, { token: await stepUp(root, key) })).status).toBe(400)
    portalRow!.role = ROLE.user
    expect((await send(root, '/api/auth/remove-passkeys', { email: 'e@example.com' }, { token: await stepUp(root, key) })).status).toBe(404)
    expect([await count(portal), await count(root)]).toEqual([1, 1])
  })
})
