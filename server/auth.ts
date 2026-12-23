import * as jose from 'jose'
import type Redis from 'ioredis'
import { createServerClient, MountOSError, type Account, type AdminClient } from '@mountos-io/admin-sdk'
import { ROLE, type AdminUser, type Capabilities, type DashboardAuthConfig } from './types'
import { providerAuthConfig } from '../src/provider/server/config'
import { openRedis } from './redis'
import { checkSigningKeyText, parseSigningKey, parseVerifyKey, signJwt, verifyJwt, type SigningKey, type VerifyKey } from '../src/lib/core/auth/jwt-keys'

const AUD_DASHBOARD = 'mountos/dashboard'
const AUD_SESSION = 'mountos/dashboard/session'
const AUD_REFRESH = 'mountos/dashboard/refresh'
const SYSTEM_ACCOUNT_ID = 0
const SYSTEM_EMAIL_DOMAIN = 'system.local'
const ACTIVE_LOOKUP_TIMEOUT_MS = 10_000

// The longest time that a deactivated user can still use a data route.
const ACTIVE_CACHE_TTL = 60 // seconds

// A refresh that runs with a revoke can sign its token this long after it, so the revoke time is
// kept longer than the token lives.
const REVOKE_MARGIN = 60 // seconds

const activeKey = (kind: 'user' | 'account', id: number) => `mountos:active:${kind}:${id}`
export const nowSeconds = () => Math.floor(Date.now() / 1000)

// The sessions of the user were revoked after the sign-in that made this token.
export class SessionRevokedError extends Error {}

// Stores the time and the tag of a revoke with one expiry, and returns the two that they replaced.
// SET with the GET option needs Redis 6.2, and the server supports 6.0.
const LUA_REVOKE = `
local previous = redis.call('MGET', KEYS[1], KEYS[2])
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[3])
redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])
return previous`

export const keyRevoked = (username: string) => `mountos:revoked:${username}`
// Exists for a session that a sign-out ended, for longer than each token of the session lives.
export const keyEnded = (sessionId: string) => `mountos:ended:${sessionId}`
const keyRevokeTag = (username: string) => `mountos:revoke-tag:${username}`

// The last revoke of a user: its time in seconds, and the tag of the caller that made it.
export type RevokeMark = { time: string | null; tag: string | null }

export const sameRevoke = (a: RevokeMark, b: RevokeMark) => a.time === b.time && a.tag === b.tag

// True when the sign-in at authTime is not later than the time of the last revoke. A time that is
// not a number refuses every sign-in.
export const isRevoked = (time: string | null, authTime: number) =>
  time !== null && !(/^\d+$/.test(time) && authTime > Number(time))

// 128 random bits. Short, because the cookies have little space left.
const newId = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url')

const keyRefresh = (jti: string) => `mountos:refresh:${jti}`
// The ids of the refresh tokens of a user.
const keyUserRefresh = (username: string) => `mountos:user-refresh:${username}`

// Replaces a refresh token by the next one and reads the marks of its session, in one step. A
// failure thus never uses up the token without a next one. ARGV[5] is empty for a user without a
// user name, who has no set of token ids. ioredis sends a command again when the connection ends
// before the answer. The key of the next token then exists, and the answer is the same.
const LUA_RENEW = `
local used = redis.call('DEL', KEYS[1])
if used == 0 then used = redis.call('EXISTS', KEYS[4]) end
local marks = redis.call('MGET', KEYS[2], KEYS[3])
if used == 1 and not marks[2] then
  redis.call('SET', KEYS[4], ARGV[1], 'EX', ARGV[2])
  if ARGV[5] ~= '' then
    redis.call('SREM', KEYS[5], ARGV[3])
    redis.call('SADD', KEYS[5], ARGV[4])
    redis.call('EXPIRE', KEYS[5], ARGV[2])
  end
end
return {used, marks}`

// Redis did not store that the sessions of a user have ended, so they can still be valid. The
// server answers 503.
export class SessionRevokeError extends Error {}

// The appserv user of the session, or its account, is deactivated. The server answers 401 and
// clears the cookies.
export class SessionInactiveError extends Error {}

// Appserv or Redis did not say if the user is active. The server answers 503 and the session
// stays, so an outage does not sign out active users.
export class UserLookupError extends Error {}

// The provider token is valid, but its user is unknown or inactive in appserv. The server answers
// 403 with one text for all these cases, so the answer does not tell which one it is.
export class UserRefusedError extends Error {}

const RESOURCES = ['accounts', 'users', 'regions', 'storages', 'volumes', 'auditLogs', 'serviceNodes', 'clientSessions', 'alerts', 'discover', 'vault', 'metrics', 'dashboard', 'license'] as const
const allCaps = (v: number) => Object.fromEntries(RESOURCES.map(r => [r, v]))

const defaults: DashboardAuthConfig = {
  sessionTTL: 24 * 60 * 60,    // 24h
  refreshTTL: 7 * 24 * 60 * 60, // 7d
  roles: {
    [ROLE.superadmin]: allCaps(15), // CRUD
    [ROLE.l1admin]: { ...allCaps(14), vault: 0, metrics: 0 },    // CRU, no delete; vault/metrics: superadmin-only
    [ROLE.l2admin]: { ...allCaps(4), vault: 0, metrics: 0 },     // read-only; vault/metrics: superadmin-only
    // For this role the capability map only drives what the UI renders; the
    // enforced policy is the USER_ROLE_ALLOWED table in authz.ts. `regions`
    // and `storages` are absent even though the volume create form reads both
    // list endpoints: that form does not gate on capabilities, and granting
    // them here would surface the storage/region screens in the UI.
    [ROLE.user]: { volumes: 15, auditLogs: 4, dashboard: 4, clientSessions: 4 }, // volumes: CRUD; rest: R-only
  },
}

function requireEnv(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is not set`)
  return v
}

// Throws when one of the marks (of keyRevoked and keyEnded) ends a session with this sign-in time.
function refuseMarks([revoked, ended]: (string | null)[], authTime: number): void {
  if (isRevoked(revoked, authTime) || ended !== null) throw new SessionRevokedError('session revoked')
}

function sessionIdOf(payload: jose.JWTPayload): string {
  if (typeof payload.sid !== 'string' || !payload.sid) throw new Error('token has no session id')
  return payload.sid
}

// The time of the sign-in. A token without the claim gives the time of its issue.
const authTimeOf = (payload: jose.JWTPayload) => (payload.at as number | undefined) ?? payload.iat ?? 0

function adminUserFromPayload(payload: jose.JWTPayload): AdminUser {
  const role = (payload.role as string) ?? ROLE.l2admin
  const user: AdminUser = {
    id: payload.sub!,
    name: payload.name as string,
    email: payload.email as string | undefined,
    role,
  }
  if (payload.username) user.username = payload.username as string
  if (payload.account_id != null) user.accountId = Number(payload.account_id)
  if (payload.user_id != null) user.userId = Number(payload.user_id)
  if (payload.volume_id != null) user.volumeId = Number(payload.volume_id)
  return user
}

// An ML-DSA-44 signature takes about 3.2 KB of the 4 KB cookie. Display claims are cut to these
// lengths, counted as JSON-escaped UTF-8 bytes (the form the token carries). The user record keeps
// the full values. With these cuts, a 100-char username and three numeric ids, the token fits
// for any name and email. A username longer than 100 chars, or one that needs JSON escapes, can
// push the cookie over the limit. The sign-in then fails with a 413.
const MAX_NAME_CLAIM_BYTES = 48
const MAX_EMAIL_CLAIM_BYTES = 64

export function truncateUtf8(value: string, maxBytes: number): string {
  let bytes = 0
  let out = ''
  for (const ch of value) {
    bytes += Buffer.byteLength(JSON.stringify(ch)) - 2
    if (bytes > maxBytes) break
    out += ch
  }
  return out
}

function userRoleClaims(user: AdminUser): Record<string, unknown> {
  const claims: Record<string, unknown> = {
    name: truncateUtf8(user.name ?? '', MAX_NAME_CLAIM_BYTES),
    email: user.email == null ? undefined : truncateUtf8(user.email, MAX_EMAIL_CLAIM_BYTES),
    role: user.role,
  }
  if (user.username) claims.username = user.username
  if (user.accountId != null) claims.account_id = user.accountId
  if (user.userId != null) claims.user_id = user.userId
  if (user.volumeId != null) claims.volume_id = user.volumeId
  return claims
}

class DashboardAuth {
  private sessionKey!: SigningKey
  private sessionPub!: VerifyKey
  private providerPub!: VerifyKey
  private redis!: Redis
  private sdk!: AdminClient
  private config: DashboardAuthConfig
  private activeLookups = new Map<string, Promise<boolean>>()

  constructor() {
    this.config = { ...defaults, ...providerAuthConfig }
  }

  get sessionTTL() { return this.config.sessionTTL }
  get refreshTTL() { return this.config.refreshTTL }
  get redisClient() { return this.redis }

  async init() {
    this.providerPub = await parseVerifyKey('PROVIDER2DASHBOARD_VERIFICATION_KEY', requireEnv('PROVIDER2DASHBOARD_VERIFICATION_KEY'))
    this.sessionKey = await parseSigningKey('DASHBOARD_SIGNING_KEY', requireEnv('DASHBOARD_SIGNING_KEY'))
    this.sessionPub = await parseVerifyKey('DASHBOARD_VERIFICATION_KEY', requireEnv('DASHBOARD_VERIFICATION_KEY'))
    if (this.sessionKey.alg !== this.sessionPub.alg) {
      throw new Error(`DASHBOARD_SIGNING_KEY (${this.sessionKey.alg}) and DASHBOARD_VERIFICATION_KEY (${this.sessionPub.alg}) use different algorithms`)
    }
    this.redis = await openRedis(requireEnv('REDIS_URL'))
    const sdkKey = requireEnv('MOUNTOS_SDK_SIGNING_KEY')
    checkSigningKeyText('MOUNTOS_SDK_SIGNING_KEY', sdkKey)
    this.sdk = createServerClient({
      baseUrl: requireEnv('MOUNTOS_APPSERV_URL'),
      privateKey: sdkKey,
    })
    console.log('Auth: keys loaded, Redis connected')
  }

  // Throws UserLookupError when appserv fails and UserRefusedError for an unknown or inactive user.
  // Any other error means that the token is not valid.
  async validateProviderToken(token: string): Promise<AdminUser> {
    const payload = await verifyJwt(token, this.providerPub, {
      audience: AUD_DASHBOARD,
      clockToleranceSeconds: 60,
      maxTokenAgeSeconds: 120,
    })
    const user = adminUserFromPayload(payload)
    if (user.username) {
      if (user.role === ROLE.user) {
        if (user.accountId == null) throw new Error('user role requires account_id claim')
        const match = await this.findActiveUser(user.accountId, user.username)
        if (!match) throw new UserRefusedError(`no active user ${JSON.stringify(user.username)} in account ${user.accountId}`)
        user.userId = match.id
      } else {
        const match = await this.findOrCreateSystemUser(user)
        user.userId = match.id
      }
    } else if (user.role === ROLE.user) {
      throw new Error('user role requires username claim')
    }
    return user
  }

  // authTime is the time of the sign-in, in seconds. A renewed token keeps it, so a revoke also
  // stops the tokens that a refresh made at the same moment. The claim name is short because the
  // cookie has little space left.
  // The session id (sid) is made at the sign-in. A renewed token keeps it, so one mark ends each
  // token of the session, also one that a refresh makes at the same moment.
  async signTokens(user: AdminUser, authTime: number, sessionId = newId()): Promise<{ token: string; refreshToken: string }> {
    const [token, refreshToken] = await Promise.all([
      this.signSessionToken(user, authTime, sessionId),
      this.signRefreshToken(user, authTime, sessionId),
    ])
    return { token, refreshToken }
  }

  async signSessionToken(user: AdminUser, authTime = nowSeconds(), sessionId = newId()): Promise<string> {
    return signJwt(this.sessionKey, { ...userRoleClaims(user), at: authTime, sid: sessionId }, {
      subject: user.id,
      audience: AUD_SESSION,
      ttlSeconds: this.config.sessionTTL,
    })
  }

  // Throws UserLookupError when Redis does not store the token.
  async signRefreshToken(user: AdminUser, authTime = nowSeconds(), sessionId = newId()): Promise<string> {
    const { jti, token } = await this.newRefreshToken(user, authTime, sessionId)
    const pipeline = this.redis.pipeline()
      .set(keyRefresh(jti), user.id, 'EX', this.config.refreshTTL)
    if (user.username) {
      const setKey = keyUserRefresh(user.username)
      pipeline.sadd(setKey, jti).expire(setKey, this.config.refreshTTL)
    }
    try {
      // exec resolves also when a command failed.
      const failed = (await pipeline.exec())?.find(([err]) => err)
      if (failed) throw failed[0]
    } catch (err) {
      throw new UserLookupError('store of the refresh token failed', { cause: err })
    }
    return token
  }

  private async newRefreshToken(user: AdminUser, authTime: number, sessionId: string): Promise<{ jti: string; token: string }> {
    const jti = newId()
    const token = await signJwt(this.sessionKey, { ...userRoleClaims(user), at: authTime, sid: sessionId }, {
      subject: user.id,
      audience: AUD_REFRESH,
      ttlSeconds: this.config.refreshTTL,
      jti,
    })
    return { jti, token }
  }

  async verifySessionToken(token: string): Promise<AdminUser> {
    return (await this.readSessionToken(token)).user
  }

  async readSessionToken(token: string): Promise<{ user: AdminUser; authTime: number; sessionId: string }> {
    const payload = await verifyJwt(token, this.sessionPub, { audience: AUD_SESSION })
    const authTime = authTimeOf(payload)
    const sessionId = sessionIdOf(payload)
    await this.refuseRevoked(payload.username as string | undefined, authTime, sessionId)
    return { user: adminUserFromPayload(payload), authTime, sessionId }
  }

  // Gives new tokens for a refresh token, which works once. It is used up only after the checks
  // pass, so the caller can send it again after a UserLookupError.
  async renewSession(oldToken: string): Promise<{ user: AdminUser; account?: Account; token: string; refreshToken: string }> {
    const payload = await verifyJwt(oldToken, this.sessionPub, { audience: AUD_REFRESH })
    const authTime = authTimeOf(payload)
    const sessionId = sessionIdOf(payload)
    await this.refuseRevoked(payload.username as string | undefined, authTime, sessionId)
    if (!payload.jti) throw new Error('refresh token has no id')
    const key = keyRefresh(payload.jti)
    const stored = await this.redis.exists(key).catch((err: unknown) => {
      throw new UserLookupError('read of the refresh token failed', { cause: err })
    })
    if (!stored) throw new Error('refresh token already consumed')
    const user = adminUserFromPayload(payload)
    const account = await this.requireActive(user)
    const [session, next] = await Promise.all([
      this.signSessionToken(user, authTime, sessionId),
      this.newRefreshToken(user, authTime, sessionId),
    ])
    // Of two requests with the same token, one deletes the key and the other one fails here. A
    // sign-out or a revoke can come after the first check, so the marks are read again.
    const [used, marks] = await this.redis.eval(
      LUA_RENEW, 5, key, keyRevoked(user.username ?? ''), keyEnded(sessionId), keyRefresh(next.jti), keyUserRefresh(user.username ?? ''),
      user.id, this.config.refreshTTL, payload.jti, next.jti, user.username ?? '',
    ).catch((err: unknown) => {
      throw new UserLookupError('use of the refresh token failed', { cause: err })
    }) as [number, (string | null)[]]
    refuseMarks(marks, authTime)
    if (!used) throw new Error('refresh token already consumed')
    return { user, account, token: session, refreshToken: next.token }
  }

  // Checks that the appserv user of a session is active, and for an account user also the
  // account, which it returns. A deactivated user loses all its sessions. A dashboard user with
  // no appserv user has nothing to check.
  async requireActive(user: AdminUser): Promise<Account | undefined> {
    const signal = AbortSignal.timeout(ACTIVE_LOOKUP_TIMEOUT_MS)
    const { userId, accountId } = user
    const [appservUser, account] = await Promise.all([
      userId == null ? undefined : this.lookup('user', () => this.sdk.users.get(userId, signal)),
      user.role !== ROLE.user || accountId == null ? undefined : this.lookup('account', () => this.sdk.accounts.get(accountId, signal)),
    ])
    if (appservUser !== null && account !== null) return account
    if (user.username) {
      try {
        await this.revokeUserSessions(user.username)
      } catch (err) {
        console.error(`auth: cannot revoke the sessions of the deactivated user ${user.username}:`, err)
      }
    }
    throw new SessionInactiveError('user or account is deactivated')
  }

  // requireActive for the routes that run on each request. An active answer counts for
  // ACTIVE_CACHE_TTL, and requests that arrive together share one lookup.
  async requireActiveCached(user: AdminUser): Promise<void> {
    const { userId, accountId } = user
    const active = await Promise.all([
      userId == null || this.isActiveCached('user', userId),
      user.role !== ROLE.user || accountId == null || this.isActiveCached('account', accountId),
    ])
    if (!active.every(Boolean)) await this.requireActive(user)
  }

  private isActiveCached(kind: 'user' | 'account', id: number): Promise<boolean> {
    const key = activeKey(kind, id)
    let running = this.activeLookups.get(key)
    if (!running) {
      running = this.readActive(kind, id).finally(() => this.activeLookups.delete(key))
      this.activeLookups.set(key, running)
    }
    return running
  }

  private async readActive(kind: 'user' | 'account', id: number): Promise<boolean> {
    const key = activeKey(kind, id)
    const cached = await this.redis.exists(key).catch((err: unknown) => {
      throw new UserLookupError(`${kind} state read failed`, { cause: err })
    })
    if (cached) return true
    const signal = AbortSignal.timeout(ACTIVE_LOOKUP_TIMEOUT_MS)
    const row = kind === 'user'
      ? await this.lookup(kind, () => this.sdk.users.get(id, signal))
      : await this.lookup(kind, () => this.sdk.accounts.get(id, signal))
    if (!row) return false
    await this.redis.set(key, '1', 'EX', ACTIVE_CACHE_TTL)
      .catch((err: unknown) => console.warn(`auth: cannot cache the state of ${kind} ${id}:`, err))
    return true
  }

  // Drops the cached state after a deactivation, so the next request asks appserv.
  async forgetActive(kind: 'user' | 'account', id: number): Promise<void> {
    await this.redis.del(activeKey(kind, id))
      .catch((err: unknown) => console.warn(`auth: cannot drop the cached state of ${kind} ${id}:`, err))
  }

  // Returns null for a deactivated or unknown user or account. Appserv hides a deactivated user
  // behind this exact 404. Another 404, for example from a load balancer, is a lookup error.
  private async lookup<T extends { isActive: boolean }>(kind: 'user' | 'account', get: () => Promise<T>): Promise<T | null> {
    try {
      const row = await get()
      return row.isActive ? row : null
    } catch (err) {
      if (err instanceof MountOSError && err.status === 404 && err.message === `${kind} not found`) return null
      throw new UserLookupError(`${kind} lookup failed`, { cause: err })
    }
  }

  resolveCapabilities(role: string): Capabilities {
    return this.config.roles[role] ?? this.config.roles[ROLE.l2admin] ?? allCaps(4)
  }

  private async findActiveUser(accountId: number, username: string) {
    // username finds the exact name. search gives one page of partial matches, which can miss the
    // user, and is for an appserv that does not know username.
    const filter = { accountId, username, search: username, page: 1, limit: 10 }
    let items
    try {
      ({ items } = await this.sdk.users.list(filter, AbortSignal.timeout(ACTIVE_LOOKUP_TIMEOUT_MS)))
    } catch (err) {
      throw new UserLookupError(`lookup of user ${JSON.stringify(username)} in account ${accountId} failed`, { cause: err })
    }
    return items.find(u => u.username === username && u.isActive) ?? null
  }

  private async findOrCreateSystemUser(user: AdminUser) {
    const match = await this.findActiveUser(SYSTEM_ACCOUNT_ID, user.username!)
    if (match) return match
    try {
      const res = await this.sdk.users.add({
        accountId: SYSTEM_ACCOUNT_ID,
        username: user.username!,
        email: user.email ?? `${user.username}@${SYSTEM_EMAIL_DOMAIN}`,
        name: user.name,
      }, AbortSignal.timeout(ACTIVE_LOOKUP_TIMEOUT_MS))
      return { id: res.id }
    } catch (err) {
      if (err instanceof MountOSError && err.status === 409) {
        const retry = await this.findActiveUser(SYSTEM_ACCOUNT_ID, user.username!)
        if (retry) return retry
        throw new UserRefusedError(`system user ${JSON.stringify(user.username)} is inactive or its name or email is in use`, { cause: err })
      }
      throw new UserLookupError(`creation of system user ${JSON.stringify(user.username)} failed`, { cause: err })
    }
  }

  // The user id in a token, without a check of the token. It only selects what a sign-out clears.
  tokenOwner(token: string | undefined): string | undefined {
    try {
      return token ? jose.decodeJwt(token).sub : undefined
    } catch {
      return undefined
    }
  }

  // Ends the session of each token. Other sessions of the user continue. A session outlives its
  // session token, so an expired token still ends it. A token that is not genuine does nothing.
  async endSessions(tokens: (string | undefined)[]): Promise<void> {
    const pipeline = this.redis.pipeline()
    for (const token of tokens) {
      const payload = token && await this.readGenuine(token)
      if (!payload) continue
      pipeline.set(keyEnded(sessionIdOf(payload)), '1', 'EX', this.markTTL)
      if (payload.aud !== AUD_REFRESH) continue
      pipeline.del(keyRefresh(payload.jti!))
      if (payload.username) pipeline.srem(keyUserRefresh(payload.username as string), payload.jti!)
    }
    // exec resolves also when a command failed.
    const failed = (await pipeline.exec())?.find(([err]) => err)
    if (failed) throw failed[0]
  }

  private async readGenuine(token: string): Promise<jose.JWTPayload | null> {
    for (const audience of [AUD_SESSION, AUD_REFRESH]) {
      try {
        const payload = await verifyJwt(token, this.sessionPub, { audience, clockToleranceSeconds: this.markTTL })
        sessionIdOf(payload)
        return payload
      } catch { /* not a genuine token of this kind */ }
    }
    return null
  }

  // A mark must live longer than each token that it refuses.
  private get markTTL() { return Math.max(this.config.sessionTTL, this.config.refreshTTL) + REVOKE_MARGIN }

  // Ends all sessions of a user, or throws SessionRevokeError. The mark comes first, because it
  // alone refuses every session and refresh token. previous is the mark that this one replaced.
  async revokeUserSessions(username: string, tag = ''): Promise<{ refreshTokens: number; mark: RevokeMark; previous: RevokeMark }> {
    try {
      const mark = { time: String(nowSeconds()), tag }
      const [time, previousTag] = await this.redis.eval(
        LUA_REVOKE, 2, keyRevoked(username), keyRevokeTag(username), mark.time, tag,
        this.markTTL,
      ) as (string | null)[]

      const setKey = keyUserRefresh(username)
      const jtis = await this.redis.smembers(setKey)
      const pipeline = this.redis.pipeline()
      for (const jti of jtis) pipeline.del(keyRefresh(jti))
      pipeline.del(setKey)
      // exec resolves also when a command failed.
      const failed = (await pipeline.exec())?.find(([err]) => err)
      if (failed) throw failed[0]
      return { refreshTokens: jtis.length, mark, previous: { time, tag: previousTag } }
    } catch (err) {
      throw new SessionRevokeError('session revoke failed', { cause: err })
    }
  }

  // Makes a change that must end all sessions with these session names. The first revoke stops the
  // change when Redis cannot store it. The second one ends a sign-in that used the old data during
  // the change.
  async changeAndRevoke<T>(usernames: string[], change: () => Promise<T>): Promise<T> {
    const revoke = () => Promise.all(usernames.map((name) => this.revokeUserSessions(name)))
    await revoke()
    const result = await change()
    await revoke()
    return result
  }

  // Refuses a sign-in that is not later than the last revoke. A later sign-in passes, so a
  // password reset or a 2FA rotation does not lock the user out. Also refuses the session with this
  // id after its sign-out. One command reads the two marks, because this runs on each request.
  async refuseRevoked(username: string | undefined, authTime: number, sessionId?: string): Promise<void> {
    if (!username && !sessionId) return
    const marks = await this.redis.mget(keyRevoked(username ?? ''), keyEnded(sessionId ?? '')).catch((err: unknown) => {
      throw new UserLookupError('revocation lookup failed', { cause: err })
    })
    refuseMarks(marks, authTime)
  }

  async revokeMark(username: string): Promise<RevokeMark> {
    const [time, tag] = await this.redis.mget(keyRevoked(username), keyRevokeTag(username))
    return { time, tag }
  }
}

export const dashboardAuth = new DashboardAuth()
