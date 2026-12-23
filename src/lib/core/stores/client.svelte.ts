import { createClient, type RequestFn, type AdminClient } from '@mountos-io/admin-sdk'
import { createBrowserRequest } from '#lib/core/api/request.js'
import { ApiError } from '#lib/core/api/errors.js'
import { authAdapter } from '#lib/config/auth.js'
import { markSessionEnded } from '#lib/core/auth/sessionended.js'
import { createStepUpHandler } from '#lib/core/stores/stepup.svelte.js'
import { showErrorToast } from '#lib/core/utils/toast.js'

const baseRequest = createBrowserRequest({
  getHeaders: async () => await authAdapter.getRequestHeaders(),
  onUnauthorized: () => {
    markSessionEnded()
    void authAdapter.signIn()
  },
  onRefreshToken: () => authAdapter.tryRefreshToken(),
  onStepUpRequired: createStepUpHandler(),
})

const toastingRequest: RequestFn = async <T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> => {
  try {
    return await baseRequest<T>(method, path, body, signal)
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    console.error(`[api] ${method} ${path}`, e)
    if (e instanceof ApiError && e.status >= 500) showErrorToast(e.message)
    else if (!(e instanceof ApiError)) showErrorToast('Unable to connect to server')
    throw e
  }
}

// Coalesce concurrent identical GETs into one in-flight request. Mount/navigation storms
// (layout polling + several components requesting the same resource at once) otherwise fan
// out duplicate calls that needlessly burn the server rate limit. Keyed by path; the shared
// request is aborted only once every awaiting caller has aborted.
type Inflight = { promise: Promise<unknown>; controller: AbortController; refs: number }
const inflightGets = new Map<string, Inflight>()

function dedupedGet<T>(path: string, run: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
  let entry = inflightGets.get(path)
  // Never join a share whose controller is already aborted, since it can only reject.
  if (entry?.controller.signal.aborted) entry = undefined
  if (!entry) {
    const controller = new AbortController()
    const promise = run(controller.signal).finally(() => {
      if (inflightGets.get(path)?.controller === controller) inflightGets.delete(path)
    })
    entry = { promise, controller, refs: 0 }
    inflightGets.set(path, entry)
  }
  const shared = entry
  shared.refs++
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal?.removeEventListener('abort', onAbort)
    const onAbort = () => {
      cleanup()
      if (--shared.refs <= 0) {
        shared.controller.abort()
        // Evict synchronously so an immediately-following refetch starts a fresh
        // request instead of joining this aborted share (the run().finally
        // cleanup only runs on the next microtask). Fixes intermittent empty
        // lists when an effect re-fires and aborts the prior in-flight GET.
        if (inflightGets.get(path) === shared) inflightGets.delete(path)
      }
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    if (signal) {
      if (signal.aborted) { onAbort(); return }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    shared.promise.then(
      (v) => { cleanup(); resolve(v as T) },
      (e) => { cleanup(); reject(e) },
    )
  })
}

const dedupedRequest: RequestFn = <T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> => {
  if (method !== 'GET') return toastingRequest<T>(method, path, body, signal)
  return dedupedGet<T>(path, (s) => toastingRequest<T>(method, path, body, s), signal)
}

export const api: AdminClient = createClient(dedupedRequest)

// Raw authenticated request for endpoints not yet in the typed SDK (e.g. license upload).
// Shares the SDK's auth refresh / step-up / toast pipeline.
export const request: RequestFn = dedupedRequest
