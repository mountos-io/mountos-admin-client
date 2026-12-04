import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'
import {
  assertSdkSigningKeySupported,
  ALG_ED25519, ALG_MLDSA44, parseSigningKey, parseVerifyKey, signJwt, verifyJwt, checkSigningKeyText,
  type SigningKey, type VerifyKey,
} from './jwt-keys'

const VECTOR_PRIVATE = 'mldsa44:AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
const VECTOR_PUBLIC_SHA256 = '9f107644c1084526af3bc8098680b05499a2325a644e388fb4f970e058d19d46'
const VECTOR_SIG_SHA256 = '3b5e95ec5104de6e7b6e64d950aad5ad6a53f134ad22e9eb456f4b422ea621ca'
const AUD = 'mountos/test'
const EMPTY = new Uint8Array(0)

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
const now = () => Math.floor(Date.now() / 1000)

function mldsaPair(seedByte: number): { signer: SigningKey; verifier: VerifyKey } {
  const { publicKey, secretKey } = ml_dsa44.keygen(new Uint8Array(32).fill(seedByte))
  return {
    signer: { alg: ALG_MLDSA44, mldsaSecret: secretKey },
    verifier: { alg: ALG_MLDSA44, mldsaPublic: publicKey },
  }
}

async function ed25519Pair(): Promise<{ signer: SigningKey; verifier: VerifyKey }> {
  const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']) as CryptoKeyPair
  return {
    signer: { alg: ALG_ED25519, ed25519: pair.privateKey },
    verifier: { alg: ALG_ED25519, ed25519: pair.publicKey },
  }
}

const claims = { name: 'Test', role: 'superadmin' }
const opts = { subject: 'u1', audience: AUD, ttlSeconds: 60 }

// Signs an arbitrary header and payload with an ML-DSA-44 key.
function forge(payload: Record<string, unknown>, signer: SigningKey, header: Record<string, unknown> = { alg: ALG_MLDSA44 }): string {
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  const input = `${enc(header)}.${enc(payload)}`
  const sig = ml_dsa44.sign(new TextEncoder().encode(input), signer.mldsaSecret!, { context: EMPTY })
  return `${input}.${Buffer.from(sig).toString('base64url')}`
}

describe('ML-DSA-44 compatibility vector', () => {
  it('matches the Go standard library public key and deterministic signature', async () => {
    const seed = new Uint8Array(Buffer.from(VECTOR_PRIVATE.slice('mldsa44:'.length), 'base64'))
    const { publicKey, secretKey } = ml_dsa44.keygen(seed)
    expect(publicKey.length).toBe(1312)
    expect(b64(publicKey).length).toBe(1752)
    expect(VECTOR_PRIVATE.length).toBe(52)
    expect(sha256(publicKey)).toBe(VECTOR_PUBLIC_SHA256)
    const sig = ml_dsa44.sign(new TextEncoder().encode('mountos-sdk-mldsa44-vector'), secretKey, {
      context: EMPTY, extraEntropy: false,
    })
    expect(sig.length).toBe(2420)
    expect(sha256(sig)).toBe(VECTOR_SIG_SHA256)
    const key = await parseSigningKey('k', VECTOR_PRIVATE)
    expect(key.mldsaSecret).toEqual(secretKey)
  })
})

describe('key parsing', () => {
  it('selects the verifier algorithm by public key size', async () => {
    const m = mldsaPair(1)
    expect((await parseVerifyKey('k', b64(m.verifier.mldsaPublic!))).alg).toBe(ALG_MLDSA44)
    const ed = await ed25519Pair()
    const raw = new Uint8Array(await crypto.subtle.exportKey('raw', ed.verifier.ed25519!))
    expect((await parseVerifyKey('k', b64(raw))).alg).toBe(ALG_ED25519)
    await expect(parseVerifyKey('k', b64(new Uint8Array(64)))).rejects.toThrow(/expected a 1312-byte/)
  })

  it('reads a tagged seed only as ML-DSA-44 and an untagged one as Ed25519', () => {
    expect(checkSigningKeyText('k', VECTOR_PRIVATE).alg).toBe(ALG_MLDSA44)
    expect(checkSigningKeyText('k', b64(new Uint8Array(32))).alg).toBe(ALG_ED25519)
    expect(checkSigningKeyText('k', b64(new Uint8Array(64))).alg).toBe(ALG_ED25519)
  })

  it('rejects malformed private key text', () => {
    expect(() => checkSigningKeyText('k', `mldsa44:${b64(new Uint8Array(64))}`)).toThrow(/32-byte ML-DSA-44 seed/)
    expect(() => checkSigningKeyText('k', `mldsa44:${b64(new Uint8Array(31))}`)).toThrow(/32-byte ML-DSA-44 seed/)
    expect(() => checkSigningKeyText('k', 'mldsa44:')).toThrow()
    expect(() => checkSigningKeyText('k', b64(new Uint8Array(40)))).toThrow(/deprecated/)
    expect(() => checkSigningKeyText('k', 'not base64!')).toThrow(/base64/)
  })

  it('parses a deprecated Ed25519 seed', async () => {
    const seedText = b64(new Uint8Array(32).fill(4))
    const signer = await parseSigningKey('k', seedText)
    expect(signer.alg).toBe(ALG_ED25519)
  })
})

describe.each([
  ['ML-DSA-44', async () => mldsaPair(7), async () => mldsaPair(9)],
  ['Ed25519', ed25519Pair, ed25519Pair],
] as const)('%s tokens', (_name, makeA, makeB) => {
  it('round trips and carries claims', async () => {
    const a = await makeA()
    const token = await signJwt(a.signer, claims, { ...opts, jti: 'j1' })
    const payload = await verifyJwt(token, a.verifier, { audience: AUD })
    expect(payload).toMatchObject({ sub: 'u1', aud: AUD, role: 'superadmin', jti: 'j1' })
  })

  it('rejects a wrong key', async () => {
    const a = await makeA()
    const b = await makeB()
    const token = await signJwt(a.signer, claims, opts)
    await expect(verifyJwt(token, b.verifier, { audience: AUD })).rejects.toThrow()
  })

  it('rejects a wrong audience', async () => {
    const a = await makeA()
    const token = await signJwt(a.signer, claims, opts)
    await expect(verifyJwt(token, a.verifier, { audience: 'other' })).rejects.toThrow()
  })

  it('rejects an expired token unless the clock tolerance covers it', async () => {
    const a = await makeA()
    const token = await signJwt(a.signer, claims, { ...opts, ttlSeconds: -10 })
    await expect(verifyJwt(token, a.verifier, { audience: AUD })).rejects.toThrow()
    await expect(verifyJwt(token, a.verifier, { audience: AUD, clockToleranceSeconds: 60 })).resolves.toBeTruthy()
  })

  it('rejects a tampered payload', async () => {
    const a = await makeA()
    const token = await signJwt(a.signer, claims, opts)
    const [h, p, s] = token.split('.')
    const forged = { ...JSON.parse(Buffer.from(p, 'base64url').toString()), role: 'x' }
    const evil = Buffer.from(JSON.stringify(forged)).toString('base64url')
    await expect(verifyJwt(`${h}.${evil}.${s}`, a.verifier, { audience: AUD })).rejects.toThrow()
  })
})

describe('algorithm confusion', () => {
  it('rejects an EdDSA token against an ML-DSA-44 key', async () => {
    const ed = await ed25519Pair()
    const m = mldsaPair(3)
    const token = await signJwt(ed.signer, claims, opts)
    await expect(verifyJwt(token, m.verifier, { audience: AUD })).rejects.toThrow(/alg does not match/)
  })

  it('rejects an ML-DSA-44 token against an Ed25519 key', async () => {
    const ed = await ed25519Pair()
    const m = mldsaPair(3)
    const token = await signJwt(m.signer, claims, opts)
    await expect(verifyJwt(token, ed.verifier, { audience: AUD })).rejects.toThrow(/alg does not match/)
  })

  it('rejects unknown and none algorithms', async () => {
    const m = mldsaPair(3)
    const payload = { aud: AUD, exp: now() + 60, iat: now() }
    for (const alg of ['none', 'HS256', 'ML-DSA-65', 'mldsa44']) {
      await expect(verifyJwt(forge(payload, m.signer, { alg }), m.verifier, { audience: AUD })).rejects.toThrow(/alg does not match/)
    }
  })

  it('rejects a crit header and a missing exp on ML-DSA-44', async () => {
    const m = mldsaPair(3)
    const crit = forge({ aud: AUD, exp: now() + 60 }, m.signer, { alg: ALG_MLDSA44, crit: ['x'], x: 1 })
    await expect(verifyJwt(crit, m.verifier, { audience: AUD })).rejects.toThrow(/crit/)
    await expect(verifyJwt(forge({ aud: AUD }, m.signer), m.verifier, { audience: AUD })).rejects.toThrow(/exp/)
  })

  it('rejects malformed tokens', async () => {
    const m = mldsaPair(3)
    for (const t of ['', 'a.b', 'a.b.c.d', '..', 'e30.e30.AAAA']) {
      await expect(verifyJwt(t, m.verifier, { audience: AUD })).rejects.toThrow()
    }
  })
})

describe('provider token age checks (ML-DSA-44)', () => {
  const o = { audience: AUD, clockToleranceSeconds: 60, maxTokenAgeSeconds: 120 }
  const m = mldsaPair(5)

  it('accepts a fresh token', async () => {
    await expect(verifyJwt(forge({ aud: AUD, iat: now(), exp: now() + 60 }, m.signer), m.verifier, o)).resolves.toBeTruthy()
  })
  it('rejects a token older than maxTokenAge plus tolerance', async () => {
    await expect(verifyJwt(forge({ aud: AUD, iat: now() - 400, exp: now() + 60 }, m.signer), m.verifier, o)).rejects.toThrow(/too old/)
  })
  it('rejects an iat in the future beyond tolerance', async () => {
    await expect(verifyJwt(forge({ aud: AUD, iat: now() + 400, exp: now() + 500 }, m.signer), m.verifier, o)).rejects.toThrow(/future/)
  })
  it('rejects a missing iat when maxTokenAge applies', async () => {
    await expect(verifyJwt(forge({ aud: AUD, exp: now() + 60 }, m.signer), m.verifier, o)).rejects.toThrow(/iat/)
  })
  it('rejects a not-yet-valid nbf', async () => {
    await expect(verifyJwt(forge({ aud: AUD, iat: now(), nbf: now() + 400, exp: now() + 500 }, m.signer), m.verifier, o)).rejects.toThrow(/not yet valid/)
  })
})

describe('SDK key guard and canonical encoding', () => {
  it('rejects an ML-DSA-44 key for the SDK with a clear error', () => {
    const text = `mldsa44:${btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))}`
    expect(() => assertSdkSigningKeySupported('K', text)).toThrow(/not supported by the installed admin SDK/)
  })
  it('accepts an Ed25519 key for the SDK', () => {
    expect(() => assertSdkSigningKeySupported('K', btoa(String.fromCharCode(...new Uint8Array(32).fill(7))))).not.toThrow()
  })
  it('rejects a signature with non-canonical trailing bits', async () => {
    const m = mldsaPair(1)
    const t = await signJwt(m.signer, { name: 'a' }, { subject: 's', audience: AUD, ttlSeconds: 60 })
    const last = t.slice(-1)
    // 2420 bytes leave 4 spare bits in the final char, so a different final char with the same value bits is non-canonical.
    const alt = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    const idx = alt.indexOf(last)
    const twin = alt[idx ^ 1]
    await expect(verifyJwt(t.slice(0, -1) + twin, m.verifier, { audience: AUD })).rejects.toThrow()
  })
})

describe('sizes', () => {
  it('keeps ML-DSA-44 session and refresh cookies under the 4096-byte browser limit', async () => {
    const m = mldsaPair(1)
    const long = {
      name: 'N'.repeat(64), email: `${'e'.repeat(64)}@${'d'.repeat(60)}.example`, role: 'user',
      username: 'u'.repeat(64), account_id: 999999999, user_id: 999999999, volume_id: 999999999,
    }
    const attrs = '; Max-Age=604800; Path=/; HttpOnly; Secure; SameSite=Strict'
    for (const [cookie, ttl] of [['mountos_session', 86400], ['mountos_refresh', 604800]] as const) {
      const token = await signJwt(m.signer, long, { subject: 'u'.repeat(36), audience: 'mountos/dashboard/refresh', ttlSeconds: ttl, jti: crypto.randomUUID() })
      const size = `${cookie}=${token}${attrs}`.length
      console.log(`${cookie} worst-case cookie bytes: ${size}`)
      expect(size).toBeLessThan(4096)
    }
  })
})
