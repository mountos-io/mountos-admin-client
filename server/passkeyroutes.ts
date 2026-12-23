import { Hono, type Context } from 'hono'
import { nowSeconds, SessionRevokedError } from './auth'
import { webauthnOpsTotal } from './metrics'
import { refuseRevokedSession } from './middleware'
import { isAdmin } from './types'
import { PasskeyLimitError, PasskeyProofError, isPasskeyChange, summarizeUserAgent, type PasskeyChange, type WebAuthnManager } from './webauthn'
import { MAX_PASSKEYS } from '../src/lib/core/auth/passkeys'
import type { LocalAuthConfig } from './localauth/types'
import type { PortalStore } from './localauth/store'
import { CodeLimitError, verifyCurrentFactor } from './localauth/factor'

// A sign-in counts as a proof for this long.
const FRESH_SIGN_IN = 5 * 60 // seconds

const limitReached = (c: Context) =>
  c.json({ status: 'passkey-limit', message: `You have ${MAX_PASSKEYS} passkeys, which is the limit. Remove one first.` }, 409)

const PROOF_MESSAGE: Record<PasskeyChange, string> = {
  register: 'Confirm your identity to add another passkey.',
  remove: 'Confirm your identity to remove this passkey.',
}

const proofRequired = (c: Context, codeAllowed: boolean, message: string, status: 403 | 429 = 403) =>
  c.json({ status: 'passkey-proof-required', message, codeAllowed }, status)

// The WebAuthn ceremonies. They run after the auth middleware and before the general step-up,
// because the authenticate routes make the step-up token. A user who has a passkey must give a
// proof to add a further one or to remove one: a step-up token of an existing passkey, a TOTP or
// backup code (portal accounts, needs portal), or a fresh sign-in. For a registration the options
// route checks the proof, and the verify route accepts only a challenge that the options route gave.
export function createPasskeyRoutes({ webauthnManager, portal }: {
  webauthnManager: WebAuthnManager
  portal?: { store: PortalStore; cfg: LocalAuthConfig }
}) {
  const app = new Hono()

  // Null when the request has a valid proof, else the refusal.
  async function refuseWithoutProof(c: Context, change: PasskeyChange): Promise<Response | null> {
    const user = c.get('mountosUser')
    if (nowSeconds() - c.get('mountosAuthTime') <= FRESH_SIGN_IN) return null

    const portalUser = await portal?.store.findById(user.id)
    const codeAllowed = !!portalUser?.totpEnabledAt
    const token = c.req.header('x-stepup-token')
    if (token) {
      return await webauthnManager.consumeStepUpToken(token, user.id, change)
        ? null
        : proofRequired(c, codeAllowed, 'The passkey check is not valid or has expired. Try again.')
    }
    const { code } = await c.req.json<{ code?: unknown }>().catch(() => ({ code: undefined }))
    if (typeof code !== 'string' || !code) return proofRequired(c, codeAllowed, PROOF_MESSAGE[change])
    try {
      if (portal && portalUser && codeAllowed && await verifyCurrentFactor('session', portal.store, portal.cfg, portalUser, code)) return null
    } catch (err) {
      if (!(err instanceof CodeLimitError)) throw err
      // The other proofs stay open.
      return proofRequired(c, false, `${err.message} Use a passkey or sign in again.`, 429)
    }
    return proofRequired(c, codeAllowed, 'The code is not correct or was already used.')
  }

  app.post('/api/webauthn/register/options', async (c) => {
    const user = c.get('mountosUser')
    // Before the refusals: an admin who cannot use its passkeys must be found too.
    if (user.username && isAdmin(user.role)) await webauthnManager.setAdminOwner(user.username, user.id)
    const existing = await webauthnManager.listCredentials(user.id)
    if (existing.length >= MAX_PASSKEYS) return limitReached(c)
    if (existing.length > 0) {
      const refusal = await refuseWithoutProof(c, 'register')
      if (refusal) return refusal
    }
    return c.json(await webauthnManager.generateRegistrationOptions(user.id, user.name, existing))
  })

  app.post('/api/webauthn/register/verify', async (c) => {
    try {
      const { response } = await c.req.json()
      const user = c.get('mountosUser')
      const session = { username: user.username, authTime: c.get('mountosAuthTime'), sessionId: c.get('mountosSessionId') }
      const { publicKey: _, ...cred } = await webauthnManager.verifyRegistration(user.id, response, summarizeUserAgent(c.req.header('user-agent')), session)
      webauthnOpsTotal.inc({ op: 'register', result: 'success' })
      return c.json(cred)
    } catch (e) {
      webauthnOpsTotal.inc({ op: 'register', result: 'failure' })
      if (e instanceof SessionRevokedError) throw e
      if (e instanceof PasskeyLimitError) return limitReached(c)
      if (e instanceof PasskeyProofError) return c.json({ status: 'failure', message: 'Another passkey was added at the same time. Try again.' }, 409)
      console.error('WebAuthn register/verify failed:', e)
      return c.json({ status: 'failure', message: 'registration failed' }, 400)
    }
  })

  app.patch('/api/webauthn/credentials/:id', async (c) => {
    const user = c.get('mountosUser')
    const body = await c.req.json<{ label?: unknown } | null>().catch(() => null)
    await refuseRevokedSession(c)
    try {
      await webauthnManager.renameCredential(user.id, c.req.param('id'), body?.label)
      return c.json({ status: 'ok' })
    } catch {
      return c.json({ status: 'failure', message: 'rename failed' }, 400)
    }
  })

  app.delete('/api/webauthn/credentials/:id', async (c) => {
    const user = c.get('mountosUser')
    const id = c.req.param('id')
    const notFound = () => c.json({ status: 'not_found', message: 'This passkey is already removed.' }, 404)
    if (!(await webauthnManager.listCredentials(user.id)).some(cred => cred.id === id)) return notFound()
    const refusal = await refuseWithoutProof(c, 'remove')
    if (refusal) return refusal
    await refuseRevokedSession(c)
    return await webauthnManager.deleteCredential(user.id, id) ? c.json({ status: 'ok' }) : notFound()
  })

  app.post('/api/webauthn/authenticate/options', async (c) => {
    const user = c.get('mountosUser')
    const options = await webauthnManager.generateAuthenticationOptions(user.id)
    return c.json(options)
  })

  // A purpose gives a token that only that passkey change accepts.
  app.post('/api/webauthn/authenticate/verify', async (c) => {
    try {
      const { response, purpose } = await c.req.json()
      const user = c.get('mountosUser')
      const stepUpToken = await webauthnManager.verifyAuthentication(user.id, response, isPasskeyChange(purpose) ? purpose : undefined)
      webauthnOpsTotal.inc({ op: 'authenticate', result: 'success' })
      return c.json({ stepUpToken })
    } catch {
      webauthnOpsTotal.inc({ op: 'authenticate', result: 'failure' })
      return c.json({ status: 'failure', message: 'authentication failed' }, 400)
    }
  })

  return app
}
