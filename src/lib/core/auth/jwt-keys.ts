import * as jose from 'jose'
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'

export const ALG_ED25519 = 'EdDSA'
export const ALG_MLDSA44 = 'ML-DSA-44'
export type JwtAlg = typeof ALG_ED25519 | typeof ALG_MLDSA44

// Private key text for ML-DSA-44: "mldsa44:" + standard base64 of the 32-byte seed.
// Untagged private text is the deprecated Ed25519 key.
export const MLDSA44_PRIVATE_PREFIX = 'mldsa44:'

const ED25519_PUBLIC_LEN = 32
const MLDSA44_PUBLIC_LEN = 1312
const MLDSA44_SIG_LEN = 2420
const SEED_LEN = 32

const ED25519_PKCS8_PREFIX = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
])
const ED25519_SPKI_PREFIX = Uint8Array.from([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
])

const EMPTY_CONTEXT = new Uint8Array(0)
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

export interface SigningKey {
  readonly alg: JwtAlg
  readonly ed25519?: CryptoKey
  readonly mldsaSecret?: Uint8Array
}

export interface VerifyKey {
  readonly alg: JwtAlg
  readonly ed25519?: CryptoKey
  readonly mldsaPublic?: Uint8Array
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

function concat(prefix: Uint8Array, tail: Uint8Array): Uint8Array {
  const out = new Uint8Array(prefix.length + tail.length)
  out.set(prefix)
  out.set(tail, prefix.length)
  return out
}

function pem(label: string, der: Uint8Array): string {
  return `-----BEGIN ${label}-----\n${bytesToBase64(der)}\n-----END ${label}-----`
}

// Checks private key text and returns its algorithm and seed. The "mldsa44:"
// tag selects ML-DSA-44 and demands exactly a 32-byte seed. Untagged text is the
// deprecated Ed25519 key: a 32-byte seed, or seed||public key (the trailing
// public half is ignored).
export function checkSigningKeyText(name: string, text: string): { alg: JwtAlg; seed: Uint8Array } {
  const trimmed = text.trim()
  if (trimmed.startsWith(MLDSA44_PRIVATE_PREFIX)) {
    const seed = decodeKeyBase64(name, trimmed.slice(MLDSA44_PRIVATE_PREFIX.length))
    if (seed.length !== SEED_LEN) {
      throw new Error(`${name}: expected a ${SEED_LEN}-byte ML-DSA-44 seed after "${MLDSA44_PRIVATE_PREFIX}", got ${seed.length} bytes`)
    }
    return { alg: ALG_MLDSA44, seed }
  }
  const bytes = decodeKeyBase64(name, trimmed)
  if (bytes.length !== 32 && bytes.length !== 64) {
    throw new Error(`${name}: expected "${MLDSA44_PRIVATE_PREFIX}<base64 seed>", or a deprecated 32-byte or 64-byte Ed25519 key, got ${bytes.length} bytes`)
  }
  return { alg: ALG_ED25519, seed: bytes.subarray(0, SEED_LEN) }
}

// The installed admin SDK signs backend tokens with Ed25519 only. Fails at startup with a
// clear message instead of a base64 or key length error on the first request.
export function assertSdkSigningKeySupported(name: string, text: string): void {
  if (checkSigningKeyText(name, text).alg === ALG_MLDSA44) {
    throw new Error(`${name}: ML-DSA-44 keys are not supported by the installed admin SDK yet. Use an Ed25519 key until the SDK is upgraded.`)
  }
}

export async function parseSigningKey(name: string, text: string): Promise<SigningKey> {
  const { alg, seed } = checkSigningKeyText(name, text)
  if (alg === ALG_MLDSA44) return { alg, mldsaSecret: ml_dsa44.keygen(seed).secretKey }
  const pkcs8 = concat(ED25519_PKCS8_PREFIX, seed)
  return { alg, ed25519: await jose.importPKCS8(pem('PRIVATE KEY', pkcs8), ALG_ED25519) }
}

// Parses a base64 public key into a verify key. The decoded size alone selects the
// algorithm, never a token header.
export async function parseVerifyKey(name: string, b64: string): Promise<VerifyKey> {
  const bytes = decodeKeyBase64(name, b64)
  if (bytes.length === MLDSA44_PUBLIC_LEN) return { alg: ALG_MLDSA44, mldsaPublic: bytes }
  if (bytes.length === ED25519_PUBLIC_LEN) {
    const spki = concat(ED25519_SPKI_PREFIX, bytes)
    return { alg: ALG_ED25519, ed25519: await jose.importSPKI(pem('PUBLIC KEY', spki), ALG_ED25519) }
  }
  throw new Error(`${name}: expected a ${MLDSA44_PUBLIC_LEN}-byte ML-DSA-44 public key or a deprecated ${ED25519_PUBLIC_LEN}-byte Ed25519 public key, got ${bytes.length} bytes`)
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
  let sig: Uint8Array
  if (key.alg === ALG_MLDSA44) {
    sig = ml_dsa44.sign(input, key.mldsaSecret!, { context: EMPTY_CONTEXT })
  } else {
    sig = new Uint8Array(await crypto.subtle.sign('Ed25519', key.ed25519!, input as Uint8Array<ArrayBuffer>))
  }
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

  if (key.alg === ALG_ED25519) {
    const { payload } = await jose.jwtVerify(token, key.ed25519!, {
      algorithms: [ALG_ED25519],
      audience: opts.audience,
      clockTolerance: opts.clockToleranceSeconds,
      maxTokenAge: opts.maxTokenAgeSeconds,
    })
    return payload
  }

  const sig = base64UrlDecode(parts[2])
  if (!sig || sig.length !== MLDSA44_SIG_LEN) throw new Error('malformed JWT signature')
  const input = encoder.encode(`${parts[0]}.${parts[1]}`)
  let ok = false
  try {
    ok = ml_dsa44.verify(sig, input, key.mldsaPublic!, { context: EMPTY_CONTEXT })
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
