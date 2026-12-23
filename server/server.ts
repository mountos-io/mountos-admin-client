import { Hono } from 'hono'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { existsSync } from 'node:fs'
import { compress } from 'hono/compress'
import { logger } from 'hono/logger'
import { secureHeaders } from 'hono/secure-headers'
import { csrf } from 'hono/csrf'
import { bootstrap } from '../src/provider/server/bootstrap'
import { providerCsrfConfig, providerCspConfig, providerStepUpRules, providerWebAuthnConfig, providerRateLimitRules, providerThrottleConfig } from '../src/provider/server/config'
import { providerAuthzMiddleware } from '../src/provider/server/middleware'
import { ROLE, type AdminUser, type CsrfConfig, type ContentSecurityPolicy, type WebAuthnConfig } from './types'
import { dashboardAuth } from './auth'
import { handleError } from './errors'
import { auth } from './middleware'
import { authz } from './authz'
import { proxy } from './proxy'
import { requireCanonicalRequest } from './request'
import { WebAuthnManager, summarizeUserAgent } from './webauthn'
import { createStepUpMiddleware } from './stepup'
import { getReleases } from './releases'
import { createRateLimiter } from './ratelimit'
import { createThrottle } from './throttle'
import { registry, metricsMiddleware, webauthnOpsTotal } from './metrics'
import { createSessionRoutes } from './sessionroutes'
import { LOCAL_LOGIN_ENABLED } from './localauth/config'
import { createLocalAuthRoutes } from './localauth/routes'

await bootstrap()

const required = ['PROVIDER2DASHBOARD_VERIFICATION_KEY', 'DASHBOARD_SIGNING_KEY', 'DASHBOARD_VERIFICATION_KEY', 'MOUNTOS_APPSERV_URL', 'MOUNTOS_SDK_SIGNING_KEY', 'REDIS_URL']
const missing = required.filter((k) => !process.env[k])
if (missing.length) {
  console.error(`Missing required env: ${missing.join(', ')}`)
  process.exit(1)
}

// HTTP/2 to appserv. Node's built-in fetch defaults to HTTP/1.1 and, worse,
// loses every response header (so it skips content-encoding decompression)
// when driven by a userland undici h2 dispatcher. So on Node only: enable ALPN
// h2 via undici and swap global fetch to undici's own, which reads h2 responses
// correctly. undici has no h2c, hence the https gate (a cleartext appserv URL
// stays HTTP/1.1). Bun and Deno negotiate h2 over TLS natively with correct
// header/decompression handling, so they need no workaround. Covers both the
// SDK client and the proxy.
const isBun = 'Bun' in globalThis
const isDeno = 'Deno' in globalThis
if (!isBun && !isDeno && process.env.MOUNTOS_APPSERV_URL!.startsWith('https:')) {
  const { setGlobalDispatcher, Agent, fetch: undiciFetch } = await import('undici')
  setGlobalDispatcher(new Agent({ allowH2: true }))
  globalThis.fetch = undiciFetch as typeof globalThis.fetch
}

await dashboardAuth.init()

const hasLocalCerts = existsSync('.certs/cert.pem')
const rpId = process.env.WEBAUTHN_RP_ID ?? (hasLocalCerts ? 'local.mountos.io' : 'localhost')
const webauthnConfig: WebAuthnConfig = {
  rpId,
  rpName: process.env.WEBAUTHN_RP_NAME ?? 'mountOS Dashboard',
  origin: process.env.WEBAUTHN_ORIGIN
    ? process.env.WEBAUTHN_ORIGIN.replace(/\/+$/, '')
    : hasLocalCerts ? `https://${rpId}:5173` : 'http://localhost:5173',
  ...providerWebAuthnConfig,
}
const webauthnManager = new WebAuthnManager(dashboardAuth.redisClient, webauthnConfig)
const stepUpMiddleware = createStepUpMiddleware(webauthnManager, providerStepUpRules)

const scriptHashes = await (async () => {
  try {
    const { readFile } = await import('fs/promises')
    const html = await readFile('./build/index.html', 'utf-8')
    const hashes: string[] = []
    for (const [, content] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))
      hashes.push(`'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`)
    }
    return hashes
  } catch { return [] }
})()

const cspDefaults: ContentSecurityPolicy = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'", ...scriptHashes],
  styleSrc: ["'self'", "'unsafe-inline'"],
  imgSrc: ["'self'", 'data:'],
  connectSrc: ["'self'"],
  fontSrc: ["'self'"],
  objectSrc: ["'none'"],
  frameAncestors: ["'none'"],
  baseUri: ["'self'"],
  formAction: ["'self'"],
}
const cspConfig = { ...cspDefaults, ...providerCspConfig }

const csrfDefaults: CsrfConfig = { whitelist: [] }
const csrfConfig = { ...csrfDefaults, ...providerCsrfConfig }

const app = new Hono()

app.onError(handleError)

// The SPA shell eagerly loads a ~114KB shared CSS chunk with nothing else
// compressing it; gzip cuts that (and every JSON/HTML/JS response) by
// ~80% on the wire. Registered first so it wraps every downstream response.
app.use(compress())
app.use(secureHeaders({ contentSecurityPolicy: cspConfig }))
// Before the access log and the metrics, so a refused path is in neither, and
// before each check that reads the path.
app.use('/api/v1/*', requireCanonicalRequest)
app.use(logger())
app.use(metricsMiddleware)

const csrfCheck = csrf(csrfConfig.origin ? { origin: csrfConfig.origin } : undefined)
app.use('/api/*', async (c, next) => {
  if (csrfConfig.whitelist.some((p) => c.req.path.startsWith(p))) return next()
  return csrfCheck(c, next)
})

const rateLimiter = createRateLimiter(dashboardAuth.redisClient, {
  rules: [
    { prefix: '/api/me', limit: 100, window: 1 },
    { prefix: '/api/auth/exchange', limit: 30, window: 60 },
    { prefix: '/api/auth/refresh', limit: 20, window: 60 },
    { prefix: '/api/webauthn', limit: 15, window: 60 },
    { prefix: '/api/auth/local/login', limit: 10, window: 60 },
    { prefix: '/api/auth/local/mfa', limit: 10, window: 60 },
    { prefix: '/api/auth/local/password', limit: 5, window: 60 },
    { prefix: '/api/auth/local/invite', limit: 20, window: 60 },
    { prefix: '/api/auth/local/totp', limit: 10, window: 60 },
    { prefix: '/api/auth/local/config', limit: 100, window: 60 },
  ],
  providerRules: providerRateLimitRules,
})
app.use('/api/*', rateLimiter)

app.get('/health', (c) => c.json({ status: 'ok' }))

app.get('/metrics', async (c) => {
  const metrics = await registry.metrics()
  return c.text(metrics, 200, { 'Content-Type': registry.contentType })
})

// Before the auth middleware: these routes make, renew, read or end the session.
app.route('/', createSessionRoutes({ webauthnManager }))

// Native username+password login extension — a no-op mount when the portal DB
// URL isn't set, so a default deployment's behavior is unchanged.
if (LOCAL_LOGIN_ENABLED) {
  app.route('/', await createLocalAuthRoutes({ webauthnManager }))
  console.log('Local login: enabled')
}

app.use('/api/*', auth)
// Throttle only the data API; auth/me/webauthn have their own rate-limit rules
// and must not share the per-user token bucket or page resource loads stall.
app.use('/api/v1/*', createThrottle(providerThrottleConfig))
app.use('/api/v1/*', authz)

// WebAuthn ceremony endpoints (before step-up; chicken-and-egg)
app.post('/api/webauthn/register/options', async (c) => {
  const user = c.get('mountosUser')
  const existing = await webauthnManager.listCredentials(user.id)
  const options = await webauthnManager.generateRegistrationOptions(user.id, user.name, existing)
  return c.json(options)
})

app.post('/api/webauthn/register/verify', async (c) => {
  try {
    const { response } = await c.req.json()
    const user = c.get('mountosUser')
    const { publicKey: _, ...cred } = await webauthnManager.verifyRegistration(user.id, response, summarizeUserAgent(c.req.header('user-agent')))
    webauthnOpsTotal.inc({ op: 'register', result: 'success' })
    return c.json(cred)
  } catch (e) {
    console.error('WebAuthn register/verify failed:', e)
    webauthnOpsTotal.inc({ op: 'register', result: 'failure' })
    return c.json({ status: 'failure', message: 'registration failed' }, 400)
  }
})

app.post('/api/webauthn/authenticate/options', async (c) => {
  const user = c.get('mountosUser')
  const options = await webauthnManager.generateAuthenticationOptions(user.id)
  return c.json(options)
})

app.post('/api/webauthn/authenticate/verify', async (c) => {
  try {
    const { response } = await c.req.json()
    const user = c.get('mountosUser')
    const stepUpToken = await webauthnManager.verifyAuthentication(user.id, response)
    webauthnOpsTotal.inc({ op: 'authenticate', result: 'success' })
    return c.json({ stepUpToken })
  } catch {
    webauthnOpsTotal.inc({ op: 'authenticate', result: 'failure' })
    return c.json({ status: 'failure', message: 'authentication failed' }, 400)
  }
})

app.get('/api/webauthn/credentials', async (c) => {
  const user = c.get('mountosUser')
  const creds = await webauthnManager.listCredentials(user.id)
  return c.json(creds.map(({ publicKey: _, ...c }) => c))
})

app.patch('/api/webauthn/credentials/:id', async (c) => {
  try {
    const { label } = await c.req.json()
    const user = c.get('mountosUser')
    await webauthnManager.renameCredential(user.id, c.req.param('id'), label)
    return c.json({ status: 'ok' })
  } catch {
    return c.json({ status: 'failure', message: 'rename failed' }, 400)
  }
})

// Published release metadata, for the "update available" indicators. Authenticated like
// every other /api route (it is fetched by the dashboard, not by a service), served from
// this server's cache so the browser never talks to the distribution bucket directly.
app.get('/api/releases', async (c) => {
  return c.json({ status: 'success', message: 'ok', data: await getReleases() })
})

app.use('/api/*', stepUpMiddleware)

app.post('/api/auth/revoke-user', async (c) => {
  const caller = c.get('mountosUser')
  if (caller.role !== ROLE.superadmin) {
    return c.json({ status: 'failure', message: 'forbidden' }, 403)
  }
  const { username } = await c.req.json<{ username: string }>()
  if (!username) {
    return c.json({ status: 'failure', message: 'username required' }, 400)
  }
  await dashboardAuth.requireActive(caller)
  const revokedCount = await dashboardAuth.revokeUserSessions(username)
  return c.json({ status: 'success', revokedRefreshTokens: revokedCount })
})

app.delete('/api/webauthn/credentials/:id', async (c) => {
  const user = c.get('mountosUser')
  const ok = await webauthnManager.deleteCredential(user.id, c.req.param('id'))
  return ok ? c.json({ status: 'ok' }) : c.json({ status: 'not_found' }, 404)
})
if (providerAuthzMiddleware) app.use('/api/*', providerAuthzMiddleware)
app.route('/', proxy)

// Cache policy for the static SPA below. Content-hashed assets are immutable
// and cached for a year, other images/fonts/styles cache for a week, and the
// app shell always revalidates so a new deploy is picked up immediately.
app.use('/*', async (c, next) => {
  await next()
  const p = c.req.path
  if (p.startsWith('/_app/immutable/')) {
    c.header('Cache-Control', 'public, max-age=31536000, immutable')
  } else if (/\.(avif|png|ico|svg|jpe?g|webp|gif|woff2?|ttf|otf|css|js)$/.test(p)) {
    c.header('Cache-Control', 'public, max-age=604800')
  } else if (p === '/' || p.endsWith('.html')) {
    c.header('Cache-Control', 'no-cache')
  }
})
app.use('/*', serveStatic({ root: './build' }))
app.get('*', serveStatic({ path: './build/index.html' }))

const port = Number(process.env.PORT ?? 3001)
console.log(`Admin server listening on :${port} → ${process.env.MOUNTOS_APPSERV_URL}`)

serve({ fetch: app.fetch, port })
