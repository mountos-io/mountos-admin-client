import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import type { WebAuthnManager } from '../webauthn'
import { dashboardAuth, isRevoked, nowSeconds, revokeTag, SessionRevokedError } from '../auth'
import { ROLE, isAdmin, type AdminUser } from '../types'
import { issueSession } from '../session'
import { sessionAuth } from '../middleware'
import { authFailuresTotal } from '../metrics'
import { loadLocalAuthConfig } from './config'
import { initPortalDb } from './db'
import { PortalStore } from './store'
import { PORTAL_STATUS, TOKEN_KIND, type PortalUser } from './types'
import { verifyCurrentFactor, verifyNewTotp, type CodeUse } from './factor'
import { portalSessionKeys, portalUsername, portalUserToAdmin } from './identity'
import { initEmailSender, sendInviteEmail, sendPasswordResetEmail } from './email'
import {
  hashPassword, verifyPassword, PASSWORD_ALGO, MIN_PASSWORD_LENGTH,
  generateTotpSecret, totpEnrollUri,
  encryptTotpSecret,
  generateBackupCodes, hashBackupCode,
  generateOpaqueToken, hashOpaqueToken,
} from './crypto'

const MFA_CHALLENGE_TTL = 300
const TOTP_SETUP_TTL = 600
const INVITE_TTL = 7 * 24 * 60 * 60
const RESET_TTL = 60 * 60
const RESEND_COOLDOWN_SECONDS = 3 * 60

const keyMfa = (challengeId: string) => `mountos:localauth:mfa:${challengeId}`
const keySetup = (setupToken: string) => `mountos:localauth:setup:${setupToken}`
const keyEnroll = (userId: string) => `mountos:localauth:enroll:${userId}`

// Returns the mark that this revoke replaced for the present session name of the user.
async function revokePortalSessions(user: PortalUser, tag?: string): Promise<string | null> {
  const names = portalSessionKeys(user)
  const revokes = await Promise.all(names.map((name) => dashboardAuth.revokeUserSessions(name, tag)))
  return revokes[names.indexOf(portalUsername(user))].previousMark
}

// Makes a change that must end all sessions of the user. The first revoke stops the change when
// Redis cannot store it. The second one ends a sign-in that used the old data during the change.
async function changeAndRevoke<T>(user: PortalUser, change: () => Promise<T>): Promise<T> {
  await revokePortalSessions(user)
  const result = await change()
  await revokePortalSessions(user)
  return result
}

// Fails when the work takes longer than ms, so a slow Redis cannot hold back an answer.
const within = <T>(ms: number, work: Promise<T>): Promise<T> =>
  Promise.race([work, sleep(ms, undefined, { ref: false }).then(() => { throw new Error(`no answer in ${ms} ms`) })])

// Ends the sessions of a sign-in that used the old authenticator during a rotation. It does not
// throw, because the caller must still answer with the new backup codes. ended is false when Redis
// cannot store it. alone is true when the first attempt passed and no other revoke came after the
// one with the same tag. The result of a failed attempt is not known, and it can still run later.
async function revokeAfterRotation(user: PortalUser, tag: string): Promise<{ ended: boolean; alone: boolean }> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const previousMark = await within(2000, revokePortalSessions(user, tag))
      return { ended: true, alone: attempt === 1 && revokeTag(previousMark) === tag }
    } catch (err) {
      console.error(`localauth: cannot end the sessions of user ${user.id} after a 2FA rotation, attempt ${attempt}:`, err)
      await sleep(200)
    }
  }
  return { ended: false, alone: false }
}

const CODE_REFUSED = 'The code is not correct or was already used.'

interface PendingTotp {
  userId: string
  secretBase32: string
}

// proven: the start had a proof of a factor that the user had then.
interface PendingEnroll extends PendingTotp {
  proven: boolean
}

// A sign-in that waits for a second factor. authTime is the time of its password check.
interface PendingSignIn {
  userId: string
  authTime: number
}

// c.req.json() rejects on an empty/invalid body — every route here treats
// that the same as "fields missing", so fall back to {} (all fields optional
// on every request type below) rather than letting the rejection bubble up.
async function readJson<T extends object>(c: Context): Promise<Partial<T>> {
  return c.req.json<T>().catch(() => ({}))
}

// The DB write (invite row, token, password change) is the durable half of
// these operations and must not roll back just because the email provider is
// down or misconfigured — that would also turn "does this email have an
// account" into an observable 200-vs-500 side channel on password/forgot.
// Callers report `emailSent` so the UI can say "created, but delivery failed."
async function trySendEmail(send: () => Promise<void>): Promise<boolean> {
  try {
    await send()
    return true
  } catch (e) {
    console.error('localauth: email send failed:', e)
    return false
  }
}

export async function createLocalAuthRoutes({ webauthnManager, stepUp }: { webauthnManager: WebAuthnManager; stepUp: MiddlewareHandler }) {
  const cfg = loadLocalAuthConfig()
  const pool = initPortalDb(cfg.databaseUrl)
  await pool.query('SELECT 1') // fail fast on a bad connection string at boot, not on first request
  const store = new PortalStore(pool)
  await initEmailSender(cfg.emailProvider, cfg.emailFrom)
  const redis = dashboardAuth.redisClient

  // Normalizes login timing whether or not the email exists, so response
  // latency doesn't reveal account existence.
  const dummyHash = await hashPassword('not-a-real-password', cfg.passwordPepper)

  async function startTotpSetup(user: PortalUser, authTime: number): Promise<{ setupToken: string; secretBase32: string; otpauthUri: string }> {
    const setupToken = generateOpaqueToken().token
    const secretBase32 = generateTotpSecret()
    const pending: PendingTotp & PendingSignIn = { userId: user.id, secretBase32, authTime }
    await redis.set(keySetup(setupToken), JSON.stringify(pending), 'EX', TOTP_SETUP_TTL)
    return { setupToken, secretBase32, otpauthUri: totpEnrollUri(secretBase32, user.email) }
  }

  // Reads the MFA challenge of a sign-in. Null when it is gone or its user is gone. A challenge
  // from before a revoke is refused here, so it uses up no factor.
  async function readChallenge(challengeId: string): Promise<{ user: PortalUser; authTime: number } | null> {
    const raw = await redis.get(keyMfa(challengeId))
    if (!raw) return null
    const { userId, authTime } = JSON.parse(raw) as PendingSignIn
    const user = await store.findById(userId)
    if (!user) return null
    await dashboardAuth.refuseRevoked(portalUsername(user), authTime)
    return { user, authTime }
  }

  async function finishTotpEnrollment(user: PortalUser, secretBase32: string): Promise<string[]> {
    const backupCodes = generateBackupCodes()
    await store.enableTotp(
      user.id, encryptTotpSecret(secretBase32, cfg.totpEncKey), backupCodes.map((code) => hashBackupCode(code, cfg.passwordPepper)),
    )
    return backupCodes
  }

  const verifyFactor = (use: CodeUse, user: PortalUser, code: unknown) => verifyCurrentFactor(use, store, cfg, user, code)

  // Gives the caller a new session after its own revoke with this tag. user is the row from before
  // the revoke. Another revoke or a change of the account since then gives no session. The time of
  // the session is taken before the checks, so a revoke that comes after them refuses it.
  async function issueAfterRevoke(c: Context, user: PortalUser, tag: string): Promise<object> {
    // A revoke refuses each sign-in of its own second, so the session starts in the next one. In
    // the extra 100 ms, a revoke that took its time in the last second gets to Redis.
    await sleep(1100 - Date.now() % 1000)
    const authTime = nowSeconds()
    if (revokeTag(await dashboardAuth.revokeMark(portalUsername(user))) !== tag) return {}
    const now = await store.findById(user.id)
    if (now?.status !== PORTAL_STATUS.active || now.role !== user.role || now.passwordHash !== user.passwordHash) return {}
    return issueSession(c, webauthnManager, portalUserToAdmin(now), authTime)
  }

  const requireSession = sessionAuth({ cookie: true })
  // For the routes that give or change access.
  const requireSessionNow = sessionAuth({ cookie: true, fresh: true })

  const app = new Hono()

  app.get('/api/auth/local/config', (c) => c.json({ enabled: true, minPasswordLength: MIN_PASSWORD_LENGTH }))

  app.post('/api/auth/local/login', async (c) => {
    const body = await readJson<{ email: string; password: string }>(c)
    const email = body.email?.trim().toLowerCase()
    const password = body.password
    if (!email || !password) return c.json({ status: 'failure', message: 'invalid credentials' }, 401)

    const authTime = nowSeconds()
    const user = await store.findByEmail(email)
    const loginable = user && user.status === PORTAL_STATUS.active
    const valid = await verifyPassword(password, cfg.passwordPepper, loginable ? user.passwordHash : dummyHash)
    if (!loginable || !valid) {
      authFailuresTotal.inc({ type: 'local_login' })
      return c.json({ status: 'failure', message: 'invalid credentials' }, 401)
    }

    const hasPasskey = await webauthnManager.hasCredentials(user.id)
    if (user.totpEnabledAt || hasPasskey) {
      const challengeId = generateOpaqueToken().token
      const pending: PendingSignIn = { userId: user.id, authTime }
      await redis.set(keyMfa(challengeId), JSON.stringify(pending), 'EX', MFA_CHALLENGE_TTL)
      return c.json({ status: 'mfa_required', challengeId, totpEnabled: !!user.totpEnabledAt, hasPasskey })
    }

    if (isAdmin(user.role) && user.totpSetupRequired) {
      const setup = await startTotpSetup(user, authTime)
      return c.json({ status: 'totp_setup_required', ...setup })
    }

    return c.json(await issueSession(c, webauthnManager, portalUserToAdmin(user), authTime))
  })

  app.post('/api/auth/local/mfa/verify', async (c) => {
    const { challengeId, code } = await readJson<{ challengeId: string; code: string }>(c)
    if (!challengeId || !code) return c.json({ status: 'failure', message: 'invalid request' }, 400)

    const challenge = await readChallenge(challengeId)
    if (!challenge) return c.json({ status: 'failure', message: 'challenge expired' }, 401)
    const { user, authTime } = challenge
    if (!user.totpSecretEnc) return c.json({ status: 'failure', message: 'invalid challenge' }, 401)

    // Before the factor check, which uses up a backup code.
    await dashboardAuth.requireActive(portalUserToAdmin(user))
    if (!await verifyFactor('signin', user, code)) {
      authFailuresTotal.inc({ type: 'local_mfa' })
      return c.json({ status: 'failure', message: CODE_REFUSED }, 401)
    }

    await redis.del(keyMfa(challengeId))
    return c.json(await issueSession(c, webauthnManager, portalUserToAdmin(user), authTime))
  })

  // Passkey as an alternative second factor, using the same pre-session
  // challengeId as the TOTP path above — the WebAuthn ceremony itself still
  // needs the browser's own challenge/response round trip via webauthnManager.
  app.post('/api/auth/local/mfa/passkey/options', async (c) => {
    const { challengeId } = await readJson<{ challengeId: string }>(c)
    if (!challengeId) return c.json({ status: 'failure', message: 'invalid request' }, 400)
    const challenge = await readChallenge(challengeId)
    if (!challenge) return c.json({ status: 'failure', message: 'challenge expired' }, 401)
    try {
      const options = await webauthnManager.generateAuthenticationOptions(challenge.user.id)
      return c.json(options)
    } catch {
      return c.json({ status: 'failure', message: 'no passkey registered' }, 400)
    }
  })

  app.post('/api/auth/local/mfa/passkey/verify', async (c) => {
    const { challengeId, response } = await readJson<{ challengeId: string; response: unknown }>(c)
    if (!challengeId || !response) return c.json({ status: 'failure', message: 'invalid request' }, 400)
    const challenge = await readChallenge(challengeId)
    if (!challenge) return c.json({ status: 'failure', message: 'challenge expired' }, 401)
    const { user, authTime } = challenge

    try {
      await webauthnManager.verifyAuthentication(user.id, response)
    } catch {
      authFailuresTotal.inc({ type: 'local_mfa_passkey' })
      return c.json({ status: 'failure', message: 'passkey verification failed' }, 401)
    }

    await redis.del(keyMfa(challengeId))
    return c.json(await issueSession(c, webauthnManager, portalUserToAdmin(user), authTime))
  })

  app.post('/api/auth/local/totp/setup/verify', async (c) => {
    const { setupToken, code } = await readJson<{ setupToken: string; code: string }>(c)
    if (!setupToken || !code) return c.json({ status: 'failure', message: 'invalid request' }, 400)

    const raw = await redis.get(keySetup(setupToken))
    if (!raw) return c.json({ status: 'failure', message: 'setup expired' }, 401)
    const pending = JSON.parse(raw) as PendingTotp & PendingSignIn
    const user = await store.findById(pending.userId)
    if (!user) return c.json({ status: 'failure', message: 'invalid setup' }, 401)

    // Before the enrollment: a refusal after it would lose the backup codes, which show only once.
    await dashboardAuth.refuseRevoked(portalUsername(user), pending.authTime)
    await dashboardAuth.requireActive(portalUserToAdmin(user))
    // The setup had only the password as proof, so it cannot replace a factor that exists now.
    if (user.totpEnabledAt || await webauthnManager.hasCredentials(user.id)) {
      return c.json({ status: 'failure', message: 'setup expired' }, 401)
    }
    if (!await verifyNewTotp('signin', user.id, pending.secretBase32, code)) {
      return c.json({ status: 'failure', message: CODE_REFUSED }, 401)
    }
    const backupCodes = await finishTotpEnrollment(user, pending.secretBase32)
    await redis.del(keySetup(setupToken))
    return c.json({ ...(await issueSession(c, webauthnManager, portalUserToAdmin(user), pending.authTime)), backupCodes })
  })

  // Self-service enrollment for accounts where TOTP isn't mandatory (the
  // seeded bootstrap admin, or any `user`-role account opting in).
  app.use('/api/auth/local/totp/enroll/*', requireSession)
  app.use('/api/auth/local/totp/status', requireSession)
  app.use('/api/auth/local/totp/backup-codes/*', requireSession)
  app.use('/api/auth/local/passkey/*', requireSession)

  // Lets a settings UI know whether the signed-in identity is a portal
  // account at all (a provider-JWT admin never has a portal_users row) and
  // whether TOTP is already enabled, without guessing from a 404.
  app.get('/api/auth/local/totp/status', async (c) => {
    const caller = c.get('mountosUser')
    const user = await store.findById(caller.id)
    return c.json({ isPortalUser: !!user, totpEnabled: !!user?.totpEnabledAt })
  })

  app.post('/api/auth/local/totp/backup-codes/regenerate', async (c) => {
    const caller = c.get('mountosUser')
    const user = await store.findById(caller.id)
    if (!user) return c.json({ status: 'failure', message: 'not found' }, 404)
    if (!user.totpEnabledAt || !user.totpSecretEnc) {
      return c.json({ status: 'failure', message: 'enable two-factor authentication first' }, 400)
    }
    const { currentCode } = await readJson<{ currentCode: string }>(c)
    if (!await verifyFactor('session', user, currentCode)) {
      return c.json({ status: 'failure', message: currentCode ? CODE_REFUSED : 'current authenticator or backup code required' }, 403)
    }
    const backupCodes = generateBackupCodes()
    await store.replaceBackupCodes(user.id, backupCodes.map((code) => hashBackupCode(code, cfg.passwordPepper)))
    return c.json({ status: 'ok', backupCodes })
  })

  // Removes a WebAuthn credential using the account's TOTP/backup-code
  // factor as proof, instead of the generic cross-cutting WebAuthn step-up
  // (server/stepup.ts) that DELETE /api/webauthn/credentials/:id sits behind
  // by default. That step-up is a chicken-and-egg dead end for exactly the
  // case this exists to cover: a passkey that's no longer reachable from the
  // current device/browser (lost phone, broken sync) can never re-authenticate
  // to authorize its own removal. TOTP is portal admins' independently
  // verifiable factor, so it works as proof here even when the passkey itself
  // doesn't.
  app.post('/api/auth/local/passkey/delete', async (c) => {
    const caller = c.get('mountosUser')
    const user = await store.findById(caller.id)
    if (!user) return c.json({ status: 'failure', message: 'not found' }, 404)
    const { credentialId, code } = await readJson<{ credentialId: string; code: string }>(c)
    if (!credentialId) return c.json({ status: 'failure', message: 'invalid request' }, 400)
    if (!await verifyFactor('session', user, code)) {
      return c.json({ status: 'failure', message: code ? CODE_REFUSED : 'current authenticator or backup code required' }, 403)
    }
    const deleted = await webauthnManager.deleteCredential(user.id, credentialId)
    if (!deleted) return c.json({ status: 'failure', message: 'credential not found' }, 404)
    return c.json({ status: 'ok' })
  })

  // Starting a new enrollment when one is already active is a 2FA takeover
  // primitive for anyone riding a hijacked session/cookie (they'd never need
  // the victim's real authenticator): rotation requires proving the CURRENT
  // factor first, exactly like changing a password requires the old one.
  app.post('/api/auth/local/totp/enroll/start', async (c) => {
    const caller = c.get('mountosUser')
    const user = await store.findById(caller.id)
    if (!user) return c.json({ status: 'failure', message: 'not found' }, 404)

    const proven = !!user.totpEnabledAt || await webauthnManager.hasCredentials(user.id)
    if (user.totpEnabledAt) {
      const { currentCode } = await readJson<{ currentCode: string }>(c)
      if (!await verifyFactor('session', user, currentCode)) {
        return c.json({ status: 'failure', message: currentCode ? CODE_REFUSED : 'current authenticator or backup code required to rotate 2FA' }, 403)
      }
    } else {
      // A code of the new authenticator is a proof for a further passkey, so a user who has a
      // passkey must show it here.
      const refusal = await stepUp(c, async () => {})
      if (refusal) return refusal
    }

    const secretBase32 = generateTotpSecret()
    const pending: PendingEnroll = { userId: user.id, secretBase32, proven }
    await redis.set(keyEnroll(user.id), JSON.stringify(pending), 'EX', TOTP_SETUP_TTL)
    return c.json({ secretBase32, otpauthUri: totpEnrollUri(secretBase32, user.email) })
  })

  app.post('/api/auth/local/totp/enroll/verify', async (c) => {
    const caller = c.get('mountosUser')
    const { code } = await readJson<{ code: string }>(c)
    if (!code) return c.json({ status: 'failure', message: 'invalid request' }, 400)
    const raw = await redis.get(keyEnroll(caller.id))
    if (!raw) return c.json({ status: 'failure', message: 'enrollment expired' }, 401)
    const pending = JSON.parse(raw) as PendingEnroll
    const user = await store.findById(caller.id)
    if (!user) return c.json({ status: 'failure', message: 'not found' }, 404)
    // The user got a passkey or an authenticator after the start, so the start had no proof of it.
    if (!pending.proven && (user.totpEnabledAt || await webauthnManager.hasCredentials(user.id))) {
      await redis.del(keyEnroll(user.id))
      return c.json({ status: 'failure', message: 'Your sign-in factors have changed. Start the setup again.' }, 403)
    }
    if (!await verifyNewTotp('session', user.id, pending.secretBase32, code)) {
      return c.json({ status: 'failure', message: CODE_REFUSED }, 401)
    }
    // A rotation invalidates every session, including this one: the whole
    // point is to shut out anyone who rode a hijacked session to get here.
    // A failure after the enrollment must not lose the backup codes, which
    // show only once.
    const rotation = !!user.totpEnabledAt
    const tag = randomUUID()
    // A revoke by another person after the session check of this request ends the rotation too.
    if (rotation && isRevoked(await revokePortalSessions(user, tag), c.get('mountosAuthTime'))) {
      throw new SessionRevokedError('session revoked')
    }
    await redis.del(keyEnroll(caller.id))
    const backupCodes = await finishTotpEnrollment(user, pending.secretBase32)
    if (!rotation) return c.json({ status: 'ok', backupCodes })

    const { ended, alone } = await revokeAfterRotation(user, tag)
    const warning = ended ? undefined : 'Other sessions of your account may still be open. Reset your password to end them.'
    if (!alone) return c.json({ status: 'ok', backupCodes, warning })

    const session = await within(5000, issueAfterRevoke(c, user, tag)).catch((err: unknown) => {
      console.error(`localauth: no new session for user ${user.id} after a 2FA rotation:`, err)
      return {}
    })
    return c.json({ ...session, status: 'ok', backupCodes, warning })
  })

  app.post('/api/auth/local/password/forgot', async (c) => {
    const { email } = await readJson<{ email: string }>(c)
    const user = email ? await store.findByEmail(email.trim().toLowerCase()) : null
    if (user && user.status === PORTAL_STATUS.active) {
      const lastIssuedAt = await store.lastTokenIssuedAt(user.id, TOKEN_KIND.resetPassword)
      const withinCooldown = lastIssuedAt && (Date.now() - lastIssuedAt.getTime()) / 1000 < RESEND_COOLDOWN_SECONDS
      // A cooldown hit still returns 200 below, same as an unknown address —
      // a 429 here would itself reveal that the account exists.
      if (!withinCooldown) {
        const { token, hash } = generateOpaqueToken()
        await store.createToken(user.id, TOKEN_KIND.resetPassword, hash, RESET_TTL)
        await trySendEmail(() => sendPasswordResetEmail(user.email, user.name, `${cfg.appUrl}/password/reset?token=${token}`))
      }
    }
    // Always 200 — do not reveal whether the address has an account.
    return c.json({ status: 'ok' })
  })

  app.post('/api/auth/local/password/reset', async (c) => {
    const { token, newPassword } = await readJson<{ token: string; newPassword: string }>(c)
    if (!token || !newPassword) return c.json({ status: 'failure', message: 'invalid request' }, 400)
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      return c.json({ status: 'failure', message: `password must be at least ${MIN_PASSWORD_LENGTH} characters` }, 400)
    }
    const user = await store.consumeToken(hashOpaqueToken(token), TOKEN_KIND.resetPassword)
    if (!user) return c.json({ status: 'failure', message: 'invalid or expired token' }, 400)
    const passwordHash = await hashPassword(newPassword, cfg.passwordPepper)
    await changeAndRevoke(user, () => store.setPassword(user.id, passwordHash, PASSWORD_ALGO))
    return c.json({ status: 'ok' })
  })

  app.post('/api/auth/local/invite/accept', async (c) => {
    const { token, password } = await readJson<{ token: string; password: string }>(c)
    if (!token || !password) return c.json({ status: 'failure', message: 'invalid request' }, 400)
    if (password.length < MIN_PASSWORD_LENGTH) {
      return c.json({ status: 'failure', message: `password must be at least ${MIN_PASSWORD_LENGTH} characters` }, 400)
    }
    const authTime = nowSeconds()
    const user = await store.consumeToken(hashOpaqueToken(token), TOKEN_KIND.invite)
    if (!user) return c.json({ status: 'failure', message: 'invalid or expired invite' }, 400)

    const passwordHash = await hashPassword(password, cfg.passwordPepper)
    const requireTotpSetup = isAdmin(user.role)
    await store.activateWithPassword(user.id, passwordHash, PASSWORD_ALGO, requireTotpSetup)

    if (requireTotpSetup) {
      const setup = await startTotpSetup(user, authTime)
      return c.json({ status: 'totp_setup_required', ...setup })
    }
    return c.json(await issueSession(c, webauthnManager, portalUserToAdmin(user), authTime))
  })

  app.use('/api/auth/local/invite/*', requireSessionNow)
  app.use('/api/auth/local/admin/*', requireSessionNow)
  app.use('/api/auth/local/invite/admin', stepUp)
  app.use('/api/auth/local/admin/role', stepUp)

  // Lets a per-user page render "Send invite" vs "Resend invite" vs
  // "Invite active" without a dedicated portal-users listing UI.
  app.get('/api/auth/local/invite/status', async (c) => {
    const caller = c.get('mountosUser')
    if (!isAdmin(caller.role)) return c.json({ status: 'failure', message: 'forbidden' }, 403)
    const email = c.req.query('email')?.trim().toLowerCase()
    if (!email) return c.json({ status: 'failure', message: 'email required' }, 400)
    const user = await store.findByEmail(email)
    return c.json({
      inviteStatus: user?.status ?? 'none',
      role: user?.role,
      emailVerified: !!user?.emailVerifiedAt,
      totpEnabled: !!user?.totpEnabledAt,
    })
  })

  app.post('/api/auth/local/invite/admin', async (c) => {
    const caller = c.get('mountosUser')
    if (caller.role !== ROLE.superadmin) return c.json({ status: 'failure', message: 'forbidden' }, 403)
    const { email, name, role } = await readJson<{ email: string; name: string; role: string }>(c)
    if (!email || !name || !role || !isAdmin(role)) return c.json({ status: 'failure', message: 'invalid request' }, 400)

    const user = await store.createInvite({ email: email.trim().toLowerCase(), name: name.trim(), role })
    const { token, hash } = generateOpaqueToken()
    await store.createToken(user.id, TOKEN_KIND.invite, hash, INVITE_TTL)
    const emailSent = await trySendEmail(() => sendInviteEmail(user.email, user.name, `${cfg.appUrl}/invite/accept?token=${token}`))
    return c.json({ status: 'ok', id: user.id, emailSent })
  })

  // Grants (or changes) admin-role access on an EXISTING portal record. It is
  // not an invite: the record must already exist (created via invite/admin,
  // invite/user, or seed-admin), and this never creates one.
  app.post('/api/auth/local/admin/role', async (c) => {
    const caller = c.get('mountosUser')
    if (caller.role !== ROLE.superadmin) return c.json({ status: 'failure', message: 'forbidden' }, 403)
    const { email, role } = await readJson<{ email: string; role: string }>(c)
    if (!email || !role || !isAdmin(role)) return c.json({ status: 'failure', message: 'invalid request' }, 400)

    const user = await store.findByEmail(email.trim().toLowerCase())
    if (!user) return c.json({ status: 'failure', message: 'no portal account exists for this email yet. Invite them first.' }, 404)

    // The role is a claim that a refresh copies, so a session keeps the old role until it ends.
    await changeAndRevoke(user, () => store.switchToAdminRole(user.id, role))
    return c.json({ status: 'ok' })
  })

  app.post('/api/auth/local/invite/user', async (c) => {
    const caller = c.get('mountosUser')
    if (!isAdmin(caller.role)) return c.json({ status: 'failure', message: 'forbidden' }, 403)
    const { email, name, accountId, appservUserId } = await readJson<{ email: string; name: string; accountId: number; appservUserId: number }>(c)
    if (!email || !name || accountId == null || appservUserId == null) {
      return c.json({ status: 'failure', message: 'invalid request' }, 400)
    }

    const user = await store.createInvite({ email: email.trim().toLowerCase(), name: name.trim(), role: ROLE.user, accountId, appservUserId })
    const { token, hash } = generateOpaqueToken()
    await store.createToken(user.id, TOKEN_KIND.invite, hash, INVITE_TTL)
    const emailSent = await trySendEmail(() => sendInviteEmail(user.email, user.name, `${cfg.appUrl}/invite/accept?token=${token}`))
    return c.json({ status: 'ok', id: user.id, emailSent })
  })

  app.post('/api/auth/local/invite/resend', async (c) => {
    const caller = c.get('mountosUser')
    if (!isAdmin(caller.role)) return c.json({ status: 'failure', message: 'forbidden' }, 403)
    const { email } = await readJson<{ email: string }>(c)
    const user = email ? await store.findByEmail(email.trim().toLowerCase()) : null
    if (!user || user.status !== PORTAL_STATUS.invited) return c.json({ status: 'failure', message: 'no pending invite' }, 400)

    const lastIssuedAt = await store.lastTokenIssuedAt(user.id, TOKEN_KIND.invite)
    const secondsSinceLast = lastIssuedAt ? (Date.now() - lastIssuedAt.getTime()) / 1000 : Infinity
    if (secondsSinceLast < RESEND_COOLDOWN_SECONDS) {
      const retryAfterSeconds = Math.ceil(RESEND_COOLDOWN_SECONDS - secondsSinceLast)
      return c.json({ status: 'failure', message: `Please wait ${retryAfterSeconds}s before resending`, retryAfterSeconds }, 429)
    }

    const { token, hash } = generateOpaqueToken()
    await store.createToken(user.id, TOKEN_KIND.invite, hash, INVITE_TTL)
    const emailSent = await trySendEmail(() => sendInviteEmail(user.email, user.name, `${cfg.appUrl}/invite/accept?token=${token}`))
    return c.json({ status: 'ok', emailSent })
  })

  return app
}
