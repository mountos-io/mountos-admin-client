import { startRegistration, startAuthentication } from '@simplewebauthn/browser'
import { authAdapter } from '#lib/config/auth.js'
import type { WebAuthnState } from '#lib/core/auth/adapter.js'
import { askPasskeyProof, type PasskeyProof } from '#lib/core/stores/stepup.svelte.js'

interface ClientCredential {
  id: string
  counter: number
  transports: string[]
  label: string
  createdAt: string
  lastUsedAt: string
}

let enrolled = $state(false)
let credentialCount = $state(0)
let credentials = $state<ClientCredential[]>([])
let loading = $state(false)

async function api(path: string, method = 'GET', body?: unknown, extraHeaders?: Record<string, string>) {
  const authHeaders = await authAdapter.getRequestHeaders()
  const headers: Record<string, string> = { ...authHeaders, ...extraHeaders }
  if (body) headers['Content-Type'] = 'application/json'
  const res = await fetch(`/api/webauthn${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    const err = new Error(data.message ?? `WebAuthn request failed (${res.status})`)
    // Callers that need to distinguish a step-up challenge (e.g. deleting the
    // credential that would itself satisfy it) read this off the error rather
    // than string-matching the message.
    Object.assign(err, { status: data.status as string | undefined, httpStatus: res.status, codeAllowed: data.codeAllowed === true })
    throw err
  }
  const text = await res.text()
  return text ? JSON.parse(text) : null
}

// Asks for a proof until the server accepts one or the user cancels.
async function registrationOptions() {
  let proof: PasskeyProof | undefined
  for (;;) {
    try {
      return await api('/register/options', 'POST',
        proof && 'code' in proof ? proof : undefined,
        proof && 'token' in proof ? { 'X-StepUp-Token': proof.token } : undefined)
    } catch (e) {
      const err = e as Error & { status?: string; httpStatus?: number; codeAllowed?: boolean }
      if (err.status !== 'passkey-proof-required') throw e
      proof = await askPasskeyProof(err.codeAllowed === true, err.message, err.httpStatus !== 429)
    }
  }
}

export function useWebAuthn() {
  return {
    get enrolled() { return enrolled },
    get credentialCount() { return credentialCount },
    get credentials() { return credentials },
    get loading() { return loading },

    setEnrollmentState(s: WebAuthnState | undefined) {
      enrolled = s?.enrolled ?? false
      credentialCount = s?.credentialCount ?? 0
    },

    async fetchCredentials() {
      loading = true
      try {
        credentials = (await api('/credentials')) ?? []
        credentialCount = credentials.length
        enrolled = credentials.length > 0
      } finally {
        loading = false
      }
    },

    async registerCredential() {
      const options = await registrationOptions()
      const attestation = await startRegistration({ optionsJSON: options })
      const cred = await api('/register/verify', 'POST', { response: attestation })
      credentials = [...credentials, cred]
      credentialCount = credentials.length
      enrolled = true
    },

    /** Returns a step-up token. With the purpose register, only the next registration accepts it. */
    async authenticate(purpose?: 'register'): Promise<string> {
      const options = await api('/authenticate/options', 'POST')
      const assertion = await startAuthentication({ optionsJSON: options })
      const { stepUpToken } = await api('/authenticate/verify', 'POST', { response: assertion, purpose })
      return stepUpToken
    },

    async deleteCredential(id: string, stepUpToken?: string) {
      const headers = stepUpToken ? { 'X-StepUp-Token': stepUpToken } : undefined
      await api(`/credentials/${encodeURIComponent(id)}`, 'DELETE', undefined, headers)
      credentials = credentials.filter(c => c.id !== id)
      credentialCount = credentials.length
      enrolled = credentials.length > 0
    },

    async renameCredential(id: string, label: string) {
      await api(`/credentials/${encodeURIComponent(id)}`, 'PATCH', { label })
      credentials = credentials.map(c => c.id === id ? { ...c, label } : c)
    },
  }
}
