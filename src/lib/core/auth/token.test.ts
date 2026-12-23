import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBrowserRequest } from '#lib/core/api/request.js'
import { TokenAuthAdapter } from './token'

// The API answers 401, and the refresh gives the status under test.
describe('a request with an expired session token', () => {
  beforeEach(() => { sessionStorage.clear() })
  afterEach(() => { vi.unstubAllGlobals() })

  it.each([[401, 1, false], [503, 0, true], [429, 0, true]])('refresh status %i: %i sign-ins, tokens kept: %s', async (status, signIns, kept) => {
    const adapter = new TokenAuthAdapter({ loginUrl: '/login', logoutUrl: '/login', userEndpoint: '/api/me' })
    adapter.storeTokens('t', 'r')
    vi.stubGlobal('fetch', async (url: string) =>
      new Response(JSON.stringify({ status: 'failure', message: 'm' }), { status: url === '/api/auth/refresh' ? status : 401 }))
    const onUnauthorized = vi.fn()
    const request = createBrowserRequest({ onUnauthorized, onRefreshToken: () => adapter.tryRefreshToken() })
    await expect(request('GET', '/api/v1/x')).rejects.toMatchObject({ status })
    expect(onUnauthorized).toHaveBeenCalledTimes(signIns)
    expect(adapter.isAuthenticated()).toBe(kept)
  })
})

it.each([
  ['the server answers 503', async () => new Response('{"status":"failure"}', { status: 503 })],
  ['the connection fails', async () => { throw new TypeError('fetch failed') }],
])('a sign-out keeps the tokens and the page when %s', async (_, answer) => {
  const adapter = new TokenAuthAdapter({ loginUrl: '#login', logoutUrl: '#signed-out', userEndpoint: '/api/me' })
  adapter.storeTokens('t', 'r')
  vi.stubGlobal('fetch', answer)
  await expect(adapter.signOut()).rejects.toThrow('failed')
  vi.unstubAllGlobals()
  expect([adapter.isAuthenticated(), sessionStorage.length, window.location.hash === '#signed-out']).toEqual([true, 2, false])
})

it('a sign-out sends the tokens of its tab', async () => {
  const adapter = new TokenAuthAdapter({ loginUrl: '#login', logoutUrl: '#login', userEndpoint: '/api/me' })
  adapter.storeTokens('t', 'r')
  const fetchMock = vi.fn(async (_path: string, _init: RequestInit) => new Response('{"status":"ok"}'))
  vi.stubGlobal('fetch', fetchMock)
  await adapter.signOut()
  vi.unstubAllGlobals()
  const [[path, init]] = fetchMock.mock.calls
  expect([path, new Headers(init.headers).get('Authorization'), init.body]).toEqual(['/api/auth/logout', 'Bearer t', '{"refreshToken":"r"}'])
  expect([adapter.isAuthenticated(), sessionStorage.length]).toEqual([false, 0])
})
