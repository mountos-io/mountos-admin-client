import { Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { TokenSigner, requestTarget, signDashboardUser } from '@mountos-io/admin-sdk'
import type { DashboardUser } from '@mountos-io/admin-sdk'
import type { AdminUser } from './types'
import { ROLE } from './types'
import { dashboardAuth } from './auth'
import { ACCOUNT_PARAM, bodyObject, foldName, isAccountParam, upstreamTarget } from './request'
import { checkSigningKeyText } from '../src/lib/core/auth/jwt-keys'

const APPSERV_URL = process.env.MOUNTOS_APPSERV_URL ?? 'http://localhost:8080'
const PRIVATE_KEY = process.env.MOUNTOS_SDK_SIGNING_KEY!
// Fail fast on a key that is not a tagged ML-DSA-44 private key.
checkSigningKeyText('MOUNTOS_SDK_SIGNING_KEY', PRIVATE_KEY)

const signer = new TokenSigner(PRIVATE_KEY)
const NO_ANSWER = 'The mountOS service does not answer. Try again in a moment.'

// Dedicated HMAC secret for the X-MountOS-Dashboard-User header. Must match the
// appserv DASHBOARD_USER_HMAC_KEY; it is a separate secret from the admin
// signing key (never the public verification key).
const DASHBOARD_USER_HMAC_KEY = process.env.DASHBOARD_USER_HMAC_KEY
if (!DASHBOARD_USER_HMAC_KEY) {
  throw new Error('DASHBOARD_USER_HMAC_KEY is required to sign the X-MountOS-Dashboard-User header')
}

// Volume fields a regular user is not allowed to set on create/edit. Rejected
// pre-proxy so a tampered client can't sneak past the UI gates. Appserv
// enforces the same constraints based on the signed DashboardUser role.
// A name with a dot is a field of a nested object.
const USER_ROLE_FORBIDDEN_VOLUME_FIELDS = ['retention.graceDays', 'restrictByLiveVolume', 'quotaLimit'] as const
const VOLUME_EDIT_PATH = /^\/api\/v1\/volumes\/\d+\/edit$/
const VOLUME_QUOTA_PATH = /^\/api\/v1\/volumes\/\d+\/quota$/
const VOLUME_CREATE_PATH = '/api/v1/volumes/create'
const VOLUME_API_KEYS_GENERATE_PATH = /^\/api\/v1\/volumes\/\d+\/api-keys\/generate$/

// Endpoints where userId must be enforced for user role via query param injection.
// The proxy overwrites the userId query param with the value from the session token
// regardless of what the client sent, so a tampered client cannot hijack another user's data.
// Only list/aggregate endpoints are included; get-by-ID paths have no userId query param.
const USER_SCOPED_QUERY_PATHS: RegExp[] = [
  /^\/api\/v1\/client-sessions\/(list|summary)$/,
]

// Audit rows are attributed by created_by, so the audit list is scoped with
// that param rather than userId. appserv treats createdBy as a plain filter and
// applies no role policy to it, so this overwrite is the only thing standing
// between a user-role caller and the account's whole operator trail. Unlike
// client-sessions, appserv does NOT independently re-scope this endpoint.
const AUDIT_LOG_LIST_PATH = /^\/api\/v1\/audit-logs\/list$/

// appserv registers its list endpoints for GET and QUERY alike, and on a QUERY
// request it reads params from the JSON body and ignores the URL query string
// completely. A scoping param must therefore be pinned in whichever channel the
// method actually reads, or it is silently dropped.
const METHOD_QUERY = 'QUERY'

// Sets one field of a body and removes each other spelling of its name.
export function setBodyField(body: string | undefined, key: string, value: unknown): string {
  const fields = Object.entries(bodyObject(body) ?? {}).filter(([name]) => foldName(name) !== foldName(key))
  return JSON.stringify({ ...Object.fromEntries(fields), [key]: value })
}

const VOLUME_API_KEYS_REVOKE_BY_USER_PATH = /^\/api\/v1\/volumes\/(\d+)\/api-keys\/revoke-by-user$/
// STT keys accept a "no user" (userId 0) mount for admins, so this one is
// pinned for the user role only. appserv already refuses a user-role caller
// asking for someone else's id; injecting keeps it consistent with the other
// two key endpoints rather than relying on that check alone.
const VOLUME_STT_KEY_GENERATE_PATH = /^\/api\/v1\/volumes\/(\d+)\/stt-key\/generate$/
const DEACTIVATE_PATH = /^\/api\/v1\/(user|account)s\/(\d+)\/deactivate$/
const CLIENT_SESSION_GET_PATH = /^\/api\/v1\/client-sessions\/(\d+)$/

// Self-service token generation: the frontend never sends a userId;
// proxy injects it from the logged-in session before forwarding to appserv.
// Appserv enforces that the user can only generate keys for their own user,
// so blindly trusting the body would let a tampered client mint keys for
// someone else. Overwrite, don't merge.
function injectGenerateApiKeysUserId(body: string | undefined, adminUser: AdminUser | undefined): { body: string; error?: undefined } | { body?: undefined; error: string } {
  if (!adminUser?.userId) return { error: 'no linked user id on this account; cannot generate API token' }
  return { body: setBodyField(body, 'userId', adminUser.userId) }
}

// Reports whether an object has a field, with its name matched as appserv does.
// A dotted path names a field of a nested object.
function hasField(obj: unknown, path: string): boolean {
  const [name, ...rest] = path.split('.')
  if (!obj || typeof obj !== 'object') return false
  return Object.entries(obj).some(([key, value]) =>
    foldName(key) === foldName(name) && (rest.length ? hasField(value, rest.join('.')) : true))
}

type CheckedBody = { body: string | undefined; error?: undefined; status?: undefined } | { body?: undefined; error: string; status: 400 | 403 }

// Refuses a volume write of a user role with a field that this role cannot set.
// The answer carries the body to forward, written from the checked object: in a
// body with the same key two times, the check sees only the last value.
export function checkUserRoleVolumeBody(path: string, method: string, body: string | undefined): CheckedBody {
  const isWrite = method === 'POST' || method === 'PUT' || method === 'PATCH'
  if (!body || !isWrite) return { body }
  if (path !== VOLUME_CREATE_PATH && !VOLUME_EDIT_PATH.test(path) && !VOLUME_QUOTA_PATH.test(path)) return { body }
  const obj = bodyObject(body)
  if (!obj) return { error: 'the request body is not a JSON object', status: 400 }
  const field = USER_ROLE_FORBIDDEN_VOLUME_FIELDS.find(name => hasField(obj, name))
  if (field) return { error: `field not permitted for this role: ${field}`, status: 403 }
  return { body: JSON.stringify(obj) }
}

export const proxy = new Hono()

proxy.all('/api/v1/*', async (c) => {
  const target = upstreamTarget(c)
  if (!target) return c.json({ status: 'failure', message: 'invalid request path or query' }, 400)
  const { path: upstreamPath, query } = target

  const method = c.req.method
  const sentBody = ['GET', 'HEAD'].includes(method) ? undefined : await c.req.text()
  const fields = bodyObject(sentBody)
  if (!fields) return c.json({ status: 'failure', message: 'invalid request body' }, 400)
  // Written from the checked object: in a body with the same name two times, the
  // checks see only the last value.
  let body = sentBody?.trim() ? JSON.stringify(fields) : undefined

  const adminUser = c.get('mountosUser') as AdminUser | undefined
  if (adminUser?.role === ROLE.user) {
    const checked = checkUserRoleVolumeBody(upstreamPath, method, body)
    if (checked.error !== undefined) {
      return c.json({ status: 'failure', message: checked.error }, checked.status)
    }
    body = checked.body

    // The account check accepts each spelling of the name, and appserv only the
    // exact one. So appserv gets the exact name with the account of the caller.
    if (adminUser.accountId != null) {
      if (method === METHOD_QUERY && Object.keys(fields).some(isAccountParam)) {
        body = setBodyField(body, ACCOUNT_PARAM, adminUser.accountId)
      }
      for (const name of [...query.keys()].filter(isAccountParam)) {
        query.delete(name)
        query.set(ACCOUNT_PARAM, String(adminUser.accountId))
      }
    }
  }

  if (method === 'POST' && VOLUME_API_KEYS_GENERATE_PATH.test(upstreamPath)) {
    const r = injectGenerateApiKeysUserId(body, adminUser)
    if (r.error) {
      return c.json({ status: 'failure', message: r.error }, 400)
    }
    body = r.body
  }

  if (adminUser?.role === ROLE.user && method === 'POST' && VOLUME_API_KEYS_REVOKE_BY_USER_PATH.test(upstreamPath)) {
    const r = injectGenerateApiKeysUserId(body, adminUser)
    if (r.error) {
      return c.json({ status: 'failure', message: r.error }, 400)
    }
    body = r.body
  }

  if (adminUser?.role === ROLE.user && method === 'POST' && VOLUME_STT_KEY_GENERATE_PATH.test(upstreamPath)) {
    const r = injectGenerateApiKeysUserId(body, adminUser)
    if (r.error) {
      return c.json({ status: 'failure', message: r.error }, 400)
    }
    body = r.body
  }

  // For user role, enforce userId from the session token on scoped list/aggregate endpoints;
  // overwrites whatever the client sent so a tampered client cannot read another user's data.
  if (adminUser?.role === ROLE.user && adminUser.userId != null && USER_SCOPED_QUERY_PATHS.some(p => p.test(upstreamPath))) {
    query.set('userId', String(adminUser.userId))
  }

  if (adminUser?.role === ROLE.user && AUDIT_LOG_LIST_PATH.test(upstreamPath)) {
    // Fail closed. A user-role session with no linked user id has no rows of
    // its own to show, and leaving the filter off would return the account's
    // entire trail instead.
    if (adminUser.userId == null) {
      return c.json({ status: 'failure', message: 'no linked user id on this account; cannot list audit logs' }, 403)
    }
    query.set('createdBy', String(adminUser.userId))
    if (method === METHOD_QUERY) {
      body = setBodyField(body, 'createdBy', String(adminUser.userId))
    }
  }

  try {
    const token = await signer.getToken()
    const headers: Record<string, string> = {
      'Authorization': `Bearer ${token}`,
    }
    if (body) headers['Content-Type'] = 'application/json'

    const search = query.toString()
    const upstreamUrl = `${APPSERV_URL}${upstreamPath}${search && `?${search}`}`
    if (adminUser) {
      headers['X-MountOS-Dashboard-User'] = await signDashboardUser(
        adminUser as DashboardUser, DASHBOARD_USER_HMAC_KEY, method, requestTarget(upstreamUrl)
      )
    }

    const res = await fetch(upstreamUrl, { method, headers, body })

    // appserv always replies JSON; a non-JSON body means an infra-level error
    // (gateway 502/504 HTML, plaintext). Detect JSON by parsing the body, not by
    // content-type: the h2 dispatcher can drop response headers, which would
    // otherwise misflag every reply as a non-JSON error.
    const text = await res.text()
    let json: { status?: string; message?: string; data?: unknown; errorCode?: number } | undefined
    try { json = JSON.parse(text) } catch { json = undefined }

    if (!json || typeof json !== 'object') {
      return c.json(
        { status: 'failure', message: text.trim().slice(0, 300) || `upstream returned ${res.status} with no body` },
        (res.status === 401 ? 502 : res.status) as ContentfulStatusCode,
      )
    }

    if (json.status !== 'success') {
      return c.json(
        { status: 'failure', message: json.message ?? 'proxy error', errorCode: json.errorCode },
        (res.status === 401 ? 502 : res.status) as ContentfulStatusCode,
      )
    }

    // Server-side ownership check for user role get-by-ID: verify the returned
    // session belongs to the caller. Client-side checks are bypassable via direct
    // proxy calls, so this enforcement must live here.
    if (
      adminUser?.role === ROLE.user &&
      adminUser.userId != null &&
      method === 'GET' &&
      CLIENT_SESSION_GET_PATH.test(upstreamPath)
    ) {
      const session = json.data as { user?: { id?: number } } | undefined
      if (session?.user?.id !== adminUser.userId) {
        return c.json({ status: 'failure', message: 'forbidden' }, 403)
      }
    }

    // The createdBy filter injected above only narrows the result if the
    // upstream understands the param. An appserv that does not know it drops
    // it and answers with the account's whole trail, so confirm every row
    // really belongs to the caller instead of trusting the request side alone.
    if (
      adminUser?.role === ROLE.user &&
      adminUser.userId != null &&
      AUDIT_LOG_LIST_PATH.test(upstreamPath)
    ) {
      const page = json.data as { items?: { createdBy?: string }[] } | undefined
      const actor = String(adminUser.userId)
      if (page?.items?.some(row => row?.createdBy !== actor)) {
        return c.json({ status: 'failure', message: 'forbidden' }, 403)
      }
    }

    return c.json({ status: 'success', message: 'ok', data: json.data })
  } catch (err: unknown) {
    const e = err as { message?: string; status?: number; errorCode?: number }
    const upstream = e.status ?? 502
    // The error of fetch when it gets no answer. Its text does not help the user.
    const noAnswer = err instanceof TypeError && err.message === 'fetch failed'
    if (noAnswer) console.error(`[proxy] ${method} ${upstreamPath}: no answer from appserv:`, err.cause ?? err)
    return c.json(
      { status: 'failure', message: noAnswer ? NO_ANSWER : e.message ?? 'proxy error', errorCode: e.errorCode },
      (upstream === 401 ? 502 : upstream) as ContentfulStatusCode,
    )
  } finally {
    // Also after a failure: appserv can fail after it stored the deactivation.
    const deactivated = method === 'POST' ? DEACTIVATE_PATH.exec(upstreamPath) : null
    if (deactivated) await dashboardAuth.forgetActive(deactivated[1] as 'user' | 'account', Number(deactivated[2]))
  }
})
