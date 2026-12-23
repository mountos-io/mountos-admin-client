import type { PortalStore } from './store'
import type { LocalAuthConfig, PortalUser } from './types'
import { decryptTotpSecret, hashBackupCode, verifyTotpCode } from './crypto'

// Shared "prove you still control the current factor" check, used by every
// action that changes or removes a factor (2FA rotation, backup-code
// regeneration, passkey removal, a further passkey). A TOTP code takes
// priority; a backup code is only consumed when the TOTP check itself didn't
// match.
export async function verifyCurrentFactor(store: PortalStore, cfg: LocalAuthConfig, user: PortalUser, code: string | undefined): Promise<boolean> {
  if (!code) return false
  if (user.totpSecretEnc && verifyTotpCode(decryptTotpSecret(user.totpSecretEnc, cfg.totpEncKey), code)) {
    return true
  }
  return store.consumeBackupCode(user.id, hashBackupCode(code, cfg.passwordPepper))
}
