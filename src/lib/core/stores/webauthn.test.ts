import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const browser = vi.hoisted(() => ({ startRegistration: vi.fn(), startAuthentication: vi.fn() }))
vi.mock('@simplewebauthn/browser', () => browser)

import { useWebAuthn } from './webauthn.svelte.js'

const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status })
let removal: () => Response
let reads: number
beforeEach(() => {
  reads = 0
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (init.method === 'DELETE') return removal()
    if (path === '/api/webauthn/credentials') return ++reads === 1 ? json([{ id: 'a' }, { id: 'b' }]) : json({ message: 'no list' }, 503)
    return json({ challenge: 'c' })
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const ids = () => useWebAuthn().credentials.map(c => c.id)

it.each([
  ['is stored', () => json({ status: 'ok' })],
  ['finds no passkey', () => json({ status: 'not_found', message: 'This passkey is already removed.' }, 404)],
])('a removal that %s takes the passkey out of the list, without a read of the list', async (_, answer) => {
  removal = answer
  await useWebAuthn().fetchCredentials()
  await useWebAuthn().deleteCredential('a')
  expect(ids()).toEqual(['b'])
  expect(reads).toBe(1)
})

it('a failed removal keeps the passkey', async () => {
  removal = () => json({ message: 'redis is down' }, 503)
  await useWebAuthn().fetchCredentials()
  await expect(useWebAuthn().deleteCredential('a')).rejects.toThrow('redis is down')
  expect(ids()).toEqual(['a', 'b'])
})

const failure = (name: string) => Object.assign(new Error('See: https://www.w3.org/TR/webauthn-2/#sctn-privacy'), { name })

it.each([
  ['NotAllowedError', 'The passkey dialog was cancelled or timed out. Try again.'],
  ['AbortError', 'The passkey dialog was cancelled or timed out. Try again.'],
  ['InvalidStateError', 'This device already has a passkey for your account.'],
  ['SecurityError', 'This browser or device cannot use the passkey.'],
])('gives its own text for the browser error %s', async (name, text) => {
  browser.startRegistration.mockRejectedValue(failure(name))
  await expect(useWebAuthn().registerCredential()).rejects.toThrow(text)
})

it('gives its own text for a cancelled sign-in dialog', async () => {
  browser.startAuthentication.mockRejectedValue(failure('NotAllowedError'))
  await expect(useWebAuthn().authenticate()).rejects.toThrow('The passkey dialog was cancelled or timed out. Try again.')
})
