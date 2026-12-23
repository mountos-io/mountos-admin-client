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
