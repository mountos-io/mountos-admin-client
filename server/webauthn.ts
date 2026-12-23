import { keyEnded, keyRevoked, SessionRevokedError } from './auth'
import type Redis from 'ioredis'
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server'
import type { AuthenticatorTransportFuture } from '@simplewebauthn/server'
import type { WebAuthnConfig, StoredCredential } from './types'
import { MAX_PASSKEYS } from '../src/lib/core/auth/passkeys'

const KEY_CREDS = (uid: string) => `mountos:webauthn:creds:${uid}`
const KEY_CHALLENGE = (uid: string) => `mountos:webauthn:challenge:${uid}`
// Registration has its own challenge, because the authenticate route gives one without a proof.
const KEY_REGISTER = (uid: string) => `mountos:webauthn:register:${uid}`
// The user id of an admin, by session username. It finds the passkeys of a provider admin, who has
// no portal record.
const KEY_OWNER = (username: string) => `mountos:webauthn:owner:${username}`
const KEY_STEPUP = (token: string) => `mountos:webauthn:stepup:${token}`

const MAX_LABEL_LENGTH = 64
const CHALLENGE_TTL = 120
const STEPUP_TTL = 300

// A step-up token for one of these passkey changes is not valid for the other one, nor for the general step-up.
export type PasskeyChange = 'register' | 'remove'
export const isPasskeyChange = (v: unknown): v is PasskeyChange => v === 'register' || v === 'remove'
const stepUpValue = (userId: string, purpose = '') => JSON.stringify([userId, purpose])

// The user has the maximum number of passkeys.
export class PasskeyLimitError extends Error {}

// The user has a passkey, and the registration started when there was none, so it has no proof.
export class PasskeyProofError extends Error {}

function validateLabel(label: unknown): string {
  if (typeof label !== 'string' || label.length === 0) return 'Security Key'
  if (label.length > MAX_LABEL_LENGTH) throw new Error(`label exceeds ${MAX_LABEL_LENGTH} characters`)
  return label
}

// Default label at registration time. A constant (e.g. the RP name) is
// useless once a second credential exists — every row reads identically in
// the settings list. A device/browser summary at least tells rows apart;
// the list UI additionally shows each credential's own createdAt so two
// passkeys registered from the same browser still differ visibly.
export function summarizeUserAgent(userAgent: string | undefined): string {
  if (!userAgent) return 'Unknown device'
  const browser = /Edg\//.test(userAgent) ? 'Edge'
    : /Chrome\//.test(userAgent) ? 'Chrome'
    : /Firefox\//.test(userAgent) ? 'Firefox'
    : /Safari\//.test(userAgent) ? 'Safari'
    : 'Browser'
  const os = /iPhone|iPad/.test(userAgent) ? 'iOS'
    : /Android/.test(userAgent) ? 'Android'
    : /Mac OS X/.test(userAgent) ? 'macOS'
    : /Windows/.test(userAgent) ? 'Windows'
    : /Linux/.test(userAgent) ? 'Linux'
    : 'device'
  return `${browser} on ${os}`
}

// Lua scripts for atomic credential mutations
const LUA_DELETE = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local creds = cjson.decode(raw)
local filtered = {}
local found = false
for _, c in ipairs(creds) do
  if c.id ~= ARGV[1] then filtered[#filtered+1] = c else found = true end
end
if not found then return 0 end
if #filtered == 0 then redis.call('DEL', KEYS[1])
else redis.call('SET', KEYS[1], cjson.encode(filtered)) end
return 1`

const LUA_RENAME = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local creds = cjson.decode(raw)
for _, c in ipairs(creds) do
  if c.id == ARGV[1] then
    c.label = ARGV[2]
    redis.call('SET', KEYS[1], cjson.encode(creds))
    return 1
  end
end
return 0`

// The rule for the revoke time is the one of isRevoked. It is checked in the same step as the write,
// so that a registration that runs during a removal of all passkeys, or during a sign-out, adds none after it.
const LUA_ADD = `
if redis.call('EXISTS', KEYS[3]) == 1 then return -3 end
local revoked = redis.call('GET', KEYS[2])
if revoked and not (string.match(revoked, '^%d+$') and tonumber(ARGV[4]) > tonumber(revoked)) then return -3 end
local raw = redis.call('GET', KEYS[1])
local creds = raw and cjson.decode(raw) or {}
if #creds >= tonumber(ARGV[1]) then return -1 end
if #creds > 0 and ARGV[3] ~= '1' then return -2 end
creds[#creds+1] = cjson.decode(ARGV[2])
redis.call('SET', KEYS[1], cjson.encode(creds))
return 1`

const LUA_UPDATE_COUNTER = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local creds = cjson.decode(raw)
for _, c in ipairs(creds) do
  if c.id == ARGV[1] then
    c.counter = tonumber(ARGV[2])
    c.lastUsedAt = ARGV[3]
    redis.call('SET', KEYS[1], cjson.encode(creds))
    return 1
  end
end
return 0`

// The session that asks for a change.
type SessionRef = { username?: string; authTime: number; sessionId: string }

export class WebAuthnManager {
  constructor(private redis: Redis, private config: WebAuthnConfig) {}

  async listCredentials(userId: string): Promise<StoredCredential[]> {
    const raw = await this.redis.get(KEY_CREDS(userId))
    if (!raw) return []
    // cjson writes an empty list as an object.
    return (JSON.parse(raw) as StoredCredential[]).map((c) => ({ ...c, transports: Array.isArray(c.transports) ? c.transports : [] }))
  }

  async hasCredentials(userId: string): Promise<boolean> {
    const raw = await this.redis.get(KEY_CREDS(userId))
    if (!raw) return false
    const creds = JSON.parse(raw)
    return Array.isArray(creds) && creds.length > 0
  }

  async setAdminOwner(username: string, userId: string): Promise<void> {
    await this.redis.set(KEY_OWNER(username), userId)
  }

  async adminOwner(username: string): Promise<string | null> {
    return this.redis.get(KEY_OWNER(username))
  }

  // Removes all passkeys of a user and its open registration. Returns the number of passkeys.
  async deleteAllCredentials(userId: string): Promise<number> {
    const count = (await this.listCredentials(userId)).length
    await this.redis.del(KEY_CREDS(userId), KEY_REGISTER(userId))
    return count
  }

  // Takes the challenge, so that it works once.
  private async takeChallenge<T>(key: string): Promise<T> {
    const raw = await this.redis.get(key)
    if (!raw || await this.redis.del(key) !== 1) throw new Error('challenge expired')
    return JSON.parse(raw) as T
  }

  async deleteCredential(userId: string, credentialId: string): Promise<boolean> {
    const result = await this.redis.eval(LUA_DELETE, 1, KEY_CREDS(userId), credentialId)
    return result === 1
  }

  async renameCredential(userId: string, credentialId: string, label: unknown): Promise<void> {
    const validated = validateLabel(label)
    const result = await this.redis.eval(LUA_RENAME, 1, KEY_CREDS(userId), credentialId, validated)
    if (result === 0) throw new Error('credential not found')
  }

  // The caller checks the proof when the user has a passkey.
  async generateRegistrationOptions(userId: string, userName: string, existing: StoredCredential[]) {
    const options = await generateRegistrationOptions({
      rpName: this.config.rpName,
      rpID: this.config.rpId,
      userName,
      excludeCredentials: existing.map(c => ({
        id: c.id,
        transports: c.transports as AuthenticatorTransportFuture[],
      })),
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        residentKey: 'preferred',
        userVerification: 'preferred',
      },
    })
    await this.redis.set(
      KEY_REGISTER(userId),
      JSON.stringify({ challenge: options.challenge, proven: existing.length > 0 }),
      'EX', CHALLENGE_TTL,
    )
    return options
  }

  async verifyRegistration(userId: string, response: unknown, label: unknown, session: SessionRef): Promise<StoredCredential> {
    const validatedLabel = validateLabel(label)
    const { challenge, proven } = await this.takeChallenge<{ challenge: string; proven: boolean }>(KEY_REGISTER(userId))

    const verification = await verifyRegistrationResponse({
      response: response as Parameters<typeof verifyRegistrationResponse>[0]['response'],
      expectedChallenge: challenge,
      expectedOrigin: this.config.origin,
      expectedRPID: this.config.rpId,
      requireUserVerification: false,
    })
    if (!verification.verified || !verification.registrationInfo) {
      throw new Error('registration verification failed')
    }

    const { credential } = verification.registrationInfo
    const now = new Date().toISOString()
    const stored: StoredCredential = {
      id: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter,
      transports: (credential.transports ?? []) as string[],
      label: validatedLabel,
      createdAt: now,
      lastUsedAt: now,
    }

    await this.addCredential(userId, stored, proven, session)
    return stored
  }

  async addCredential(userId: string, cred: StoredCredential, proven: boolean, session: SessionRef): Promise<void> {
    const result = await this.redis.eval(
      LUA_ADD, 3, KEY_CREDS(userId), keyRevoked(session.username ?? ''), keyEnded(session.sessionId),
      MAX_PASSKEYS, JSON.stringify(cred), proven ? '1' : '0', session.authTime,
    )
    if (result === -1) throw new PasskeyLimitError('passkey limit reached')
    if (result === -2) throw new PasskeyProofError('a further passkey needs a proof')
    if (result === -3) throw new SessionRevokedError('session revoked')
  }

  async generateAuthenticationOptions(userId: string) {
    const creds = await this.listCredentials(userId)
    if (creds.length === 0) throw new Error('no credentials registered')
    const options = await generateAuthenticationOptions({
      rpID: this.config.rpId,
      allowCredentials: creds.map(c => ({
        id: c.id,
        transports: c.transports as AuthenticatorTransportFuture[],
      })),
      userVerification: 'preferred',
    })
    await this.redis.set(
      KEY_CHALLENGE(userId),
      JSON.stringify({ challenge: options.challenge }),
      'EX', CHALLENGE_TTL,
    )
    return options
  }

  // Returns a step-up token for the general step-up, or for the given purpose only.
  async verifyAuthentication(userId: string, response: unknown, purpose?: PasskeyChange): Promise<string> {
    const { challenge } = await this.takeChallenge<{ challenge: string }>(KEY_CHALLENGE(userId))

    const creds = await this.listCredentials(userId)
    const resp = response as Parameters<typeof verifyAuthenticationResponse>[0]['response']
    const credId = resp.id
    const cred = creds.find(c => c.id === credId)
    if (!cred) throw new Error('credential not found')

    const verification = await verifyAuthenticationResponse({
      response: resp,
      expectedChallenge: challenge,
      expectedOrigin: this.config.origin,
      expectedRPID: this.config.rpId,
      requireUserVerification: false,
      credential: {
        id: cred.id,
        publicKey: Buffer.from(cred.publicKey, 'base64url'),
        counter: cred.counter,
        transports: cred.transports as AuthenticatorTransportFuture[],
      },
    })
    if (!verification.verified) throw new Error('authentication verification failed')

    const now = new Date().toISOString()
    await this.redis.eval(
      LUA_UPDATE_COUNTER, 1, KEY_CREDS(userId),
      credId, verification.authenticationInfo.newCounter, now,
    )

    const token = crypto.randomUUID()
    await this.redis.set(KEY_STEPUP(token), stepUpValue(userId, purpose), 'EX', STEPUP_TTL)
    return token
  }

  async consumeStepUpToken(token: string, userId: string, purpose?: PasskeyChange): Promise<boolean> {
    const stored = await this.redis.get(KEY_STEPUP(token))
    if (stored !== stepUpValue(userId, purpose)) return false
    const deleted = await this.redis.del(KEY_STEPUP(token))
    return deleted === 1
  }
}
