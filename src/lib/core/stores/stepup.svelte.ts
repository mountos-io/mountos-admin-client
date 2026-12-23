export class StepUpCancelledError extends Error {
  constructor() { super('cancelled'); this.name = 'StepUpCancelledError' }
}

/** The proof for a further passkey: a step-up token of an existing one, or an authenticator or backup code. */
export type PasskeyProof = { token: string } | { code: string }

/** authenticate asks for a passkey. add-passkey asks for the proof that the server needs before a further passkey. */
export type StepUpRequest =
  | { mode: 'authenticate'; resolve: (token: string) => void; reject: (err: Error) => void }
  | { mode: 'add-passkey'; codeAllowed: boolean; message: string; signInAllowed: boolean; resolve: (proof: PasskeyProof) => void; reject: (err: Error) => void }

let current = $state.raw<StepUpRequest | null>(null)
let queue: StepUpRequest[] = []

function enqueue(request: StepUpRequest) {
  if (current) queue.push(request)
  else current = request
}

function finish() {
  current = queue.shift() ?? null
}

export function useStepUp() {
  return {
    get request() { return current },
    complete(token: string) {
      if (current?.mode === 'authenticate') current.resolve(token)
      finish()
    },
    completeProof(proof: PasskeyProof) {
      if (current?.mode === 'add-passkey') current.resolve(proof)
      finish()
    },
    cancel() {
      const err = new StepUpCancelledError()
      current?.reject(err)
      for (const q of queue) q.reject(err)
      current = null
      queue = []
    },
  }
}

export function createStepUpHandler(): () => Promise<string> {
  return () => new Promise((resolve, reject) => enqueue({ mode: 'authenticate', resolve, reject }))
}

export function askPasskeyProof(codeAllowed: boolean, message: string, signInAllowed = true): Promise<PasskeyProof> {
  return new Promise((resolve, reject) => enqueue({ mode: 'add-passkey', codeAllowed, message, signInAllowed, resolve, reject }))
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
