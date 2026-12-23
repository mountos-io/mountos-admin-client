// 4-bit CRUD flags: C=8 R=4 U=2 D=1. D valid only when CRU all set (0b1111)
export const Cap = { C: 8, R: 4, U: 2, D: 1 } as const
export type Capabilities = Record<string, number>

import { ROLE, type Role } from '../src/lib/core/auth/roles'

export { ROLE, isAdmin, type Role } from '../src/lib/core/auth/roles'

export interface AdminUser {
  id: string
  name: string
  email?: string
  role: string
  username?: string
  accountId?: number
  userId?: number
  volumeId?: number
}

// Typed Hono context variables: middleware stashes the authenticated user
// under 'mountosUser', and every handler/middleware reads it back typed.
// 'mountosAuthTime' is the time of its sign-in, in seconds. A refresh keeps it.
// 'mountosSessionId' is the id that all tokens of the session have.
declare module 'hono' {
  interface ContextVariableMap {
    mountosUser: AdminUser
    mountosAuthTime: number
    mountosSessionId: string
  }
}

// Built-in roles are required; providers may add extra string-keyed entries.
export interface DashboardAuthConfig {
  sessionTTL: number  // seconds
  refreshTTL: number  // seconds
  roles: Record<Role, Capabilities> & Record<string, Capabilities>
}

export interface CsrfConfig {
  whitelist: string[]  // path prefixes that bypass CSRF check
  origin?: string | string[] | ((origin: string) => boolean)
}

export interface StepUpRule {
  method?: string
  pattern: RegExp
}

export interface WebAuthnConfig {
  rpId: string
  rpName: string
  origin: string
}

export interface StoredCredential {
  id: string
  publicKey: string
  counter: number
  transports: string[]
  label: string
  createdAt: string
  lastUsedAt: string
}

export interface RateLimitRule {
  prefix: string
  limit: number
  window: number
  /** Refuses a request that is not a GET when the limiter cannot count it. */
  strict?: boolean
}

export interface ThrottleConfig {
  limit: number   // max requests per window per token
  window: number  // seconds
}

export interface ContentSecurityPolicy {
  defaultSrc: string[]
  scriptSrc: string[]
  styleSrc: string[]
  imgSrc: string[]
  connectSrc: string[]
  fontSrc: string[]
  objectSrc: string[]
  frameAncestors: string[]
  baseUri: string[]
  formAction: string[]
}
