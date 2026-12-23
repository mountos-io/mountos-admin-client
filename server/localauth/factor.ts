import { randomUUID } from 'node:crypto'
import type { PortalStore } from './store'
import type { LocalAuthConfig, PortalUser } from './types'
import { dashboardAuth } from '../auth'
import { rateLimitHitsTotal } from '../metrics'
import { LUA_SLIDE } from '../ratelimit'
import { decryptTotpSecret, hashBackupCode, verifyTotpCode } from './crypto'

const MAX_WRONG_CODES = 5
export const WRONG_CODE_WINDOW = 15 * 60 // seconds
// Longer than the 150 seconds in which verifyTotpCode accepts one code.
const USED_CODE_TTL = 180 // seconds

// The code step of a sign-in has its own count, so a stolen session cannot stop the sign-in.
export type CodeUse = 'signin' | 'session'

const keyWrongCodes = (use: CodeUse, userId: string) => `mountos:localauth:wrongcodes:${use}:${userId}`
const keyUsedCode = (userId: string, code: string) => `mountos:localauth:usedcode:${userId}:${code}`

// The user has sent too many wrong codes. The server answers 429.
export class CodeLimitError extends Error {
  constructor() {
    super(`Too many wrong codes. No code is accepted for up to ${WRONG_CODE_WINDOW / 60} minutes.`)
  }
}

// Runs a code check under the limit of wrong codes, which has one count for each user and
// use. The try is counted before the check and removed after a correct code, so parallel
// requests cannot pass the limit. A Redis error before the check refuses the code.
async function limited(use: CodeUse, userId: string, check: () => Promise<boolean>): Promise<boolean> {
  const redis = dashboardAuth.redisClient
  const key = keyWrongCodes(use, userId)
  const id = randomUUID()
  const [allowed] = await redis.eval(LUA_SLIDE, 1, key, Date.now(), WRONG_CODE_WINDOW * 1000, MAX_WRONG_CODES, id) as [number]
  if (!allowed) {
    rateLimitHitsTotal.inc({ prefix: 'localauth-code' })
    throw new CodeLimitError()
  }
  if (!await check()) return false
  // The check can use up the code, so a failure here must not refuse it. The try then counts as wrong.
  await redis.zrem(key, id)
    .catch((err: unknown) => console.error(`localauth: cannot remove the try of a correct code of user ${userId}:`, err))
  return true
}

// Accepts a TOTP code once (RFC 6238, section 5.2).
async function useTotpCode(userId: string, secretBase32: string, code: string): Promise<boolean> {
  if (!verifyTotpCode(secretBase32, code)) return false
  const redis = dashboardAuth.redisClient
  const key = keyUsedCode(userId, code)
  const id = randomUUID()
  if (await redis.set(key, id, 'EX', USED_CODE_TTL, 'NX') === 'OK') return true
  // ioredis sends a command again when the connection ends before the answer. The key then has the
  // id of this try. Another try has another id.
  return await redis.get(key) === id
}

// Checks the first code of a new authenticator.
export async function verifyNewTotp(use: CodeUse, userId: string, secretBase32: string, code: unknown): Promise<boolean> {
  if (typeof code !== 'string' || !code) return false
  return limited(use, userId, () => useTotpCode(userId, secretBase32, code))
}

// Shared "prove you still control the current factor" check, used by every
// action that changes or removes a factor (2FA rotation, backup-code
// regeneration, passkey removal, a further passkey) and by the sign-in. A TOTP
// code takes priority; a backup code is only consumed when the TOTP check
// itself didn't match.
export async function verifyCurrentFactor(use: CodeUse, store: PortalStore, cfg: LocalAuthConfig, user: PortalUser, code: unknown): Promise<boolean> {
  if (typeof code !== 'string' || !code) return false
  return limited(use, user.id, async () =>
    (!!user.totpSecretEnc && await useTotpCode(user.id, decryptTotpSecret(user.totpSecretEnc, cfg.totpEncKey), code))
    || store.consumeBackupCode(user.id, hashBackupCode(code, cfg.passwordPepper)))
}
