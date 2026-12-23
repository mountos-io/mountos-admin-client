// Thin client for the native-login extension's own endpoints (/api/auth/local/*).
// These sit outside the generated appserv SDK, so requests go through
// fetchWithStepUp with the same auth-header + cookie pattern used by revokeAdminSessions
// in stores/users.svelte.ts.
import { authAdapter } from '#lib/config/auth.js'
import { TokenAuthAdapter } from '#lib/core/auth/token.js'
import { fetchWithStepUp } from '#lib/core/stores/stepup.svelte.js'

async function authHeaders(): Promise<Record<string, string>> {
  return { 'Content-Type': 'application/json', ...await authAdapter.getRequestHeaders() }
}

async function req<T>(path: string, method: 'GET' | 'POST', body?: unknown): Promise<T> {
  const res = await fetchWithStepUp(path, {
    method,
    headers: await authHeaders(),
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'include',
  })
  const data = await res.json().catch(() => ({})) as Record<string, unknown>
  if (!res.ok) throw new Error((data.message as string) || 'Request failed')
  return data as T
}

export interface TotpStatus {
  isPortalUser: boolean
  totpEnabled: boolean
}

export interface TotpEnrollStart {
  secretBase32: string
  otpauthUri: string
}

export type PortalInviteStatus = 'none' | 'invited' | 'active' | 'disabled'

export const DEFAULT_MIN_PASSWORD_LENGTH = 8

export interface LocalAuthConfig {
  enabled: boolean
  minPasswordLength: number
}

async function fetchLocalAuthConfig(): Promise<LocalAuthConfig> {
  try {
    const res = await fetch('/api/auth/local/config', { credentials: 'same-origin' })
    if (!res.ok) return { enabled: false, minPasswordLength: DEFAULT_MIN_PASSWORD_LENGTH }
    const data = await res.json() as { enabled?: boolean; minPasswordLength?: number }
    return {
      enabled: data.enabled === true,
      minPasswordLength: data.minPasswordLength ?? DEFAULT_MIN_PASSWORD_LENGTH,
    }
  } catch {
    return { enabled: false, minPasswordLength: DEFAULT_MIN_PASSWORD_LENGTH }
  }
}

export async function fetchLocalLoginEnabled(): Promise<boolean> {
  return (await fetchLocalAuthConfig()).enabled
}

// Server is the source of truth for the password-length policy (server/localauth/crypto.ts
// MIN_PASSWORD_LENGTH); every password-entry form fetches it here rather than hard-coding
// its own value, so client-side validation can never drift from what the server accepts.
export async function fetchMinPasswordLength(): Promise<number> {
  return (await fetchLocalAuthConfig()).minPasswordLength
}

export const localAuthApi = {
  totpStatus: () => req<TotpStatus>('/api/auth/local/totp/status', 'GET'),
  totpEnrollStart: (currentCode?: string) =>
    req<TotpEnrollStart>('/api/auth/local/totp/enroll/start', 'POST', currentCode ? { currentCode } : {}),
  // A rotation ends every session and gives this tab a new one.
  async totpEnrollVerify(code: string) {
    const res = await req<{ status: string; backupCodes: string[]; warning?: string; token?: string; refreshToken?: string }>(
      '/api/auth/local/totp/enroll/verify', 'POST', { code },
    )
    if (res.token && authAdapter instanceof TokenAuthAdapter) authAdapter.storeTokens(res.token, res.refreshToken)
    return res
  },
  regenerateBackupCodes: (currentCode: string) =>
    req<{ status: string; backupCodes: string[] }>('/api/auth/local/totp/backup-codes/regenerate', 'POST', { currentCode }),
  deletePasskey: (credentialId: string, code: string) =>
    req<{ status: string }>('/api/auth/local/passkey/delete', 'POST', { credentialId, code }),
  inviteAdmin: (body: { email: string; name: string; role: string }) =>
    req<{ status: string; id: string; emailSent: boolean }>('/api/auth/local/invite/admin', 'POST', body),
  switchAdminRole: (body: { email: string; role: string }) =>
    req<{ status: string }>('/api/auth/local/admin/role', 'POST', body),
  inviteUser: (body: { email: string; name: string; accountId: number; appservUserId: number }) =>
    req<{ status: string; id: string; emailSent: boolean }>('/api/auth/local/invite/user', 'POST', body),
  resendInvite: (email: string) =>
    req<{ status: string; emailSent: boolean }>('/api/auth/local/invite/resend', 'POST', { email }),
  inviteStatus: (email: string) =>
    req<{ inviteStatus: PortalInviteStatus; role?: string; emailVerified: boolean; totpEnabled: boolean }>(
      `/api/auth/local/invite/status?email=${encodeURIComponent(email)}`, 'GET',
    ),
}
