import { useWebAuthn } from '#lib/core/stores/webauthn.svelte.js'

export class StepUpCancelledError extends Error {
  constructor() { super('cancelled'); this.name = 'StepUpCancelledError' }
}

export interface StepUpRequest {
  mode: 'register' | 'authenticate'
  resolve: (token: string) => void
  reject: (err: Error) => void
}

let current = $state<StepUpRequest | null>(null)
let queue: { resolve: (token: string) => void; reject: (err: Error) => void }[] = []

function drainQueue(err: Error) {
  for (const q of queue) q.reject(err)
  queue = []
}

export function useStepUp() {
  return {
    get request() { return current },
    complete(token: string) {
      current?.resolve(token)
      current = null
      if (queue.length > 0) startNext()
    },
    cancel() {
      const err = new StepUpCancelledError()
      current?.reject(err)
      current = null
      drainQueue(err)
    },
  }
}

function startNext() {
  const webauthn = useWebAuthn()
  const next = queue.shift()
  if (!next) return
  current = { mode: webauthn.enrolled ? 'authenticate' : 'register', ...next }
}

export function createStepUpHandler(): () => Promise<string> {
  const webauthn = useWebAuthn()
  return () => {
    if (current) {
      return new Promise<string>((resolve, reject) => {
        queue.push({ resolve, reject })
      })
    }
    return new Promise<string>((resolve, reject) => {
      current = { mode: webauthn.enrolled ? 'authenticate' : 'register', resolve, reject }
    })
  }
}

const askStepUp = createStepUpHandler()

/** For the auth routes, which the SDK client does not cover. Sends the request again with a token when the server asks for a step-up. */
export async function fetchWithStepUp(path: string, init: RequestInit & { headers: Record<string, string> }): Promise<Response> {
  const res = await fetch(path, init)
  if (res.status !== 403) return res
  const body = await res.clone().json().catch(() => ({})) as { status?: string }
  if (body.status !== 'step-up-required') return res
  return fetch(path, { ...init, headers: { ...init.headers, 'X-StepUp-Token': await askStepUp() } })
}
