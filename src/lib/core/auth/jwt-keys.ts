import * as jose from 'jose'
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'

export const ALG_MLDSA44 = 'ML-DSA-44'
export type JwtAlg = typeof ALG_MLDSA44

// Private key text for ML-DSA-44: "mldsa44:" + standard base64 of the 32-byte seed.
export const MLDSA44_PRIVATE_PREFIX = 'mldsa44:'

const MLDSA44_PUBLIC_LEN = 1312
const MLDSA44_SIG_LEN = 2420
const SEED_LEN = 32

const EMPTY_CONTEXT = new Uint8Array(0)
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

export interface SigningKey {
  readonly alg: JwtAlg
  readonly mldsaSecret: Uint8Array
}

export interface VerifyKey {
  readonly alg: JwtAlg
  readonly mldsaPublic: Uint8Array
}

export interface SignOptions {
  subject: string
  audience: string
  ttlSeconds: number
  jti?: string
}

export interface VerifyOptions {
  audience: string
  clockToleranceSeconds?: number
  maxTokenAgeSeconds?: number
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin)
}

function base64ToBytes(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    // Rejects non-canonical text that atob tolerates (missing padding, stray bits).
    return bytesToBase64(out) === b64 ? out : null
  } catch {
    return null
  }
}

function decodeKeyBase64(name: string, text: string): Uint8Array {
  const bytes = base64ToBytes(text.trim())
  if (!bytes) throw new Error(`${name}: not canonical standard base64`)
  return bytes
}

function base64UrlEncode(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64UrlDecode(part: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) return null
  const pad = (4 - (part.length % 4)) % 4
  if (pad === 3) return null
  const std = part.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(pad)
  try {
    const bin = atob(std)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    // Rejects non-canonical text (stray trailing bits) that atob tolerates.
    return base64UrlEncode(out) === part ? out : null
  } catch {
    return null
  }
}

// Checks private key text and returns its seed. Only the "mldsa44:" tag with
// exactly a 32-byte seed is accepted. Untagged text, such as an Ed25519 key, is refused.
export function checkSigningKeyText(name: string, text: string): { alg: JwtAlg; seed: Uint8Array } {
  const trimmed = text.trim()
  if (!trimmed.startsWith(MLDSA44_PRIVATE_PREFIX)) {
    throw new Error(`${name}: expected "${MLDSA44_PRIVATE_PREFIX}<base64 seed>" (an ML-DSA-44 private key)`)
  }
  const seed = decodeKeyBase64(name, trimmed.slice(MLDSA44_PRIVATE_PREFIX.length))
  if (seed.length !== SEED_LEN) {
    throw new Error(`${name}: expected a ${SEED_LEN}-byte ML-DSA-44 seed after "${MLDSA44_PRIVATE_PREFIX}", got ${seed.length} bytes`)
  }
  return { alg: ALG_MLDSA44, seed }
}

export async function parseSigningKey(name: string, text: string): Promise<SigningKey> {
  const { alg, seed } = checkSigningKeyText(name, text)
  return { alg, mldsaSecret: ml_dsa44.keygen(seed).secretKey }
}

// Parses a base64 ML-DSA-44 public key into a verify key. Any other size is refused.
export async function parseVerifyKey(name: string, b64: string): Promise<VerifyKey> {
  const bytes = decodeKeyBase64(name, b64)
  if (bytes.length !== MLDSA44_PUBLIC_LEN) {
    throw new Error(`${name}: expected a ${MLDSA44_PUBLIC_LEN}-byte ML-DSA-44 public key, got ${bytes.length} bytes`)
  }
  return { alg: ALG_MLDSA44, mldsaPublic: bytes }
}

export async function signJwt(key: SigningKey, claims: Record<string, unknown>, opts: SignOptions): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const payload = {
    ...claims,
    sub: opts.subject,
    aud: opts.audience,
    iat: now,
    exp: now + opts.ttlSeconds,
    ...(opts.jti ? { jti: opts.jti } : {}),
  }
  const header = base64UrlEncode(encoder.encode(JSON.stringify({ alg: key.alg })))
  const body = base64UrlEncode(encoder.encode(JSON.stringify(payload)))
  const input = encoder.encode(`${header}.${body}`)
  const sig = ml_dsa44.sign(input, key.mldsaSecret, { context: EMPTY_CONTEXT })
  return `${header}.${body}.${base64UrlEncode(sig)}`
}

function parseJsonObject(bytes: Uint8Array): Record<string, unknown> {
  const v: unknown = JSON.parse(decoder.decode(bytes))
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('JWT part is not a JSON object')
  return v as Record<string, unknown>
}

// Verifies a compact JWT against a trusted key. The header alg must equal the
// key's algorithm. The header never selects the verifier.
export async function verifyJwt(token: string, key: VerifyKey, opts: VerifyOptions): Promise<jose.JWTPayload> {
  const parts = token.split('.')
  if (parts.length !== 3) throw new Error('malformed JWT')
  const headerBytes = base64UrlDecode(parts[0])
  if (!headerBytes) throw new Error('malformed JWT header')
  const header = parseJsonObject(headerBytes)
  if (header.alg !== key.alg) throw new Error(`JWT alg does not match the trusted key (${key.alg})`)
  if ('crit' in header) throw new Error('JWT crit header is not supported')

  const sig = base64UrlDecode(parts[2])
  if (!sig || sig.length !== MLDSA44_SIG_LEN) throw new Error('malformed JWT signature')
  const input = encoder.encode(`${parts[0]}.${parts[1]}`)
  let ok = false
  try {
    ok = ml_dsa44.verify(sig, input, key.mldsaPublic, { context: EMPTY_CONTEXT })
  } catch {
    ok = false
  }
  if (!ok) throw new Error('JWT signature verification failed')

  const payloadBytes = base64UrlDecode(parts[1])
  if (!payloadBytes) throw new Error('malformed JWT payload')
  const payload = parseJsonObject(payloadBytes) as jose.JWTPayload
  checkClaims(payload, opts)
  return payload
}

function numericClaim(payload: jose.JWTPayload, name: 'exp' | 'nbf' | 'iat'): number | undefined {
  const v = payload[name]
  if (v === undefined) return undefined
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`JWT ${name} claim must be a number`)
  return v
}

function checkClaims(payload: jose.JWTPayload, opts: VerifyOptions): void {
  const now = Math.floor(Date.now() / 1000)
  const tol = opts.clockToleranceSeconds ?? 0

  const aud = payload.aud
  const audOk = typeof aud === 'string' ? aud === opts.audience : Array.isArray(aud) && aud.includes(opts.audience)
  if (!audOk) throw new Error('JWT audience mismatch')

  const exp = numericClaim(payload, 'exp')
  if (exp === undefined) throw new Error('JWT exp claim is required')
  if (exp <= now - tol) throw new Error('JWT expired')

  const nbf = numericClaim(payload, 'nbf')
  if (nbf !== undefined && nbf > now + tol) throw new Error('JWT not yet valid')

  const iat = numericClaim(payload, 'iat')
  if (opts.maxTokenAgeSeconds !== undefined) {
    if (iat === undefined) throw new Error('JWT iat claim is required')
    const age = now - iat
    if (age < -tol) throw new Error('JWT iat is in the future')
    if (age - tol > opts.maxTokenAgeSeconds) throw new Error('JWT too old')
  }
}
