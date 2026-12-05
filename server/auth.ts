import * as jose from 'jose'
import Redis from 'ioredis'
import { createServerClient, MountOSError, type AdminClient } from '@mountos-io/admin-sdk'
import { ROLE, type AdminUser, type Capabilities, type DashboardAuthConfig } from './types'
import { providerAuthConfig } from '../src/provider/server/config'
import { checkSigningKeyText, parseSigningKey, parseVerifyKey, signJwt, verifyJwt, type SigningKey, type VerifyKey } from '../src/lib/core/auth/jwt-keys'

const AUD_DASHBOARD = 'mountos/dashboard'
const AUD_SESSION = 'mountos/dashboard/session'
const AUD_REFRESH = 'mountos/dashboard/refresh'
const SYSTEM_ACCOUNT_ID = 0
const SYSTEM_EMAIL_DOMAIN = 'system.local'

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
const MAX_EMAIL_CLAIM_BYTES = 80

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
    this.redis = new Redis(requireEnv('REDIS_URL'))
    await this.redis.ping()
    const sdkKey = requireEnv('MOUNTOS_SDK_SIGNING_KEY')
    checkSigningKeyText('MOUNTOS_SDK_SIGNING_KEY', sdkKey)
    this.sdk = createServerClient({
      baseUrl: requireEnv('MOUNTOS_APPSERV_URL'),
      privateKey: sdkKey,
    })
    console.log('Auth: keys loaded, Redis connected')
  }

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
        if (!match) throw new Error('no active user found for account')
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

  async signSessionToken(user: AdminUser): Promise<string> {
    return signJwt(this.sessionKey, userRoleClaims(user), {
      subject: user.id,
      audience: AUD_SESSION,
      ttlSeconds: this.config.sessionTTL,
      jti: crypto.randomUUID(),
    })
  }

  async signRefreshToken(user: AdminUser): Promise<string> {
    const jti = crypto.randomUUID()
    const token = await signJwt(this.sessionKey, userRoleClaims(user), {
      subject: user.id,
      audience: AUD_REFRESH,
      ttlSeconds: this.config.refreshTTL,
      jti,
    })
    const pipeline = this.redis.pipeline()
      .set(`mountos:refresh:${jti}`, user.id, 'EX', this.config.refreshTTL)
    if (user.username) {
      const setKey = `mountos:user-refresh:${user.username}`
      pipeline.sadd(setKey, jti).expire(setKey, this.config.refreshTTL)
    }
    await pipeline.exec()
    return token
  }

  async verifySessionToken(token: string): Promise<AdminUser> {
    const payload = await verifyJwt(token, this.sessionPub, { audience: AUD_SESSION })
    return adminUserFromPayload(payload)
  }

  async verifyRefreshToken(token: string): Promise<AdminUser> {
    const payload = await verifyJwt(token, this.sessionPub, { audience: AUD_REFRESH })
    if (!payload.jti || !await this.redis.del(`mountos:refresh:${payload.jti}`)) {
      throw new Error('refresh token already consumed')
    }
    if (payload.username) await this.redis.srem(`mountos:user-refresh:${payload.username}`, payload.jti)
    return adminUserFromPayload(payload)
  }

  resolveCapabilities(role: string): Capabilities {
    return this.config.roles[role] ?? this.config.roles[ROLE.l2admin] ?? allCaps(4)
  }

  private async findActiveUser(accountId: number, username: string) {
    const { items } = await this.sdk.users.list({ accountId, search: username, page: 1, limit: 10 })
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
      })
      return { id: res.id }
    } catch (err) {
      if (err instanceof MountOSError && err.status === 409) {
        const retry = await this.findActiveUser(SYSTEM_ACCOUNT_ID, user.username!)
        if (retry) return retry
      }
      throw err
    }
  }

  async fetchAccountForUser(accountId: number) {
    return this.sdk.accounts.get(accountId)
  }

  async revokeRefreshToken(token: string) {
    try {
      const { jti, username } = jose.decodeJwt(token) as jose.JWTPayload & { username?: string }
      if (jti) {
        await this.redis.del(`mountos:refresh:${jti}`)
        if (username) await this.redis.srem(`mountos:user-refresh:${username}`, jti)
      }
    } catch (e) {
      console.warn('Failed to revoke refresh token:', e)
    }
  }

  async revokeUserSessions(username: string): Promise<number> {
    const setKey = `mountos:user-refresh:${username}`
    const jtis = await this.redis.smembers(setKey)

    const pipeline = this.redis.pipeline()
    for (const jti of jtis) pipeline.del(`mountos:refresh:${jti}`)
    pipeline.del(setKey)
    pipeline.set(`mountos:revoked:${username}`, '1', 'EX', this.config.sessionTTL)
    await pipeline.exec()

    return jtis.length
  }

  async isUserRevoked(username: string | undefined): Promise<boolean> {
    if (!username) return false
    return await this.redis.exists(`mountos:revoked:${username}`) === 1
  }
}

export const dashboardAuth = new DashboardAuth()
