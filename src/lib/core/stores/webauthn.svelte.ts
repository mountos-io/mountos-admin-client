import { startRegistration, startAuthentication } from '@simplewebauthn/browser'
import { authAdapter } from '#lib/config/auth.js'
import type { WebAuthnState } from '#lib/core/auth/adapter.js'
import { passkeyDialog } from '#lib/core/auth/passkeys.js'
import { askPasskeyProof, type PasskeyChange, type PasskeyProof } from '#lib/core/stores/stepup.svelte.js'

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
    Object.assign(err, { status: data.status as string | undefined, httpStatus: res.status, codeAllowed: data.codeAllowed === true })
    throw err
  }
  const text = await res.text()
  return text ? JSON.parse(text) : null
}

// Asks for a proof until the server accepts one or the user cancels.
async function apiWithProof(change: PasskeyChange, path: string, method: string) {
  let proof: PasskeyProof | undefined
  for (;;) {
    try {
      return await api(path, method,
        proof && 'code' in proof ? proof : undefined,
        proof && 'token' in proof ? { 'X-StepUp-Token': proof.token } : undefined)
    } catch (e) {
      const err = e as Error & { status?: string; codeAllowed?: boolean }
      if (err.status !== 'passkey-proof-required') throw e
      proof = await askPasskeyProof(change, err.codeAllowed === true, err.message)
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
      const options = await apiWithProof('register', '/register/options', 'POST')
      const attestation = await passkeyDialog(() => startRegistration({ optionsJSON: options }))
      const cred = await api('/register/verify', 'POST', { response: attestation })
      credentials = [...credentials, cred]
      credentialCount = credentials.length
      enrolled = true
    },

    /** Returns a step-up token. With a purpose, only that passkey change accepts it. */
    async authenticate(purpose?: PasskeyChange): Promise<string> {
      const options = await api('/authenticate/options', 'POST')
      const assertion = await passkeyDialog(() => startAuthentication({ optionsJSON: options }))
      const { stepUpToken } = await api('/authenticate/verify', 'POST', { response: assertion, purpose })
      return stepUpToken
    },

    async deleteCredential(id: string) {
      try {
        await apiWithProof('remove', `/credentials/${encodeURIComponent(id)}`, 'DELETE')
      } catch (e) {
        // The passkey is already removed, for example in another tab.
        if ((e as { status?: string }).status !== 'not_found') throw e
      }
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
