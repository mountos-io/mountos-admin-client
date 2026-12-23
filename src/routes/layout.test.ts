import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest'

const { fetchAccounts, shell } = vi.hoisted(() => ({ fetchAccounts: vi.fn(), shell: vi.fn() }))

vi.mock('$app/navigation', () => ({ goto: vi.fn() }))
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/') } }))
vi.mock('#lib/core/stores/accounts.svelte.js', () => ({
  useAccounts: () => ({ fetchAccounts, accounts: [{ id: 1 }], selectAccount: vi.fn() }),
}))
vi.mock('#lib/stores/preferences.svelte.js', () => ({ usePreferences: () => ({ defaultAccountId: null }) }))
vi.mock('#lib/components/layout/Shell.svelte', () => ({ default: shell }))
vi.mock('#lib/components/ui/sonner/index.js', () => ({ Toaster: () => {} }))

const me = (status: number) => new Response(JSON.stringify({ user: { id: 'a', name: 'a', role: 'superadmin' } }), { status })
const down = async () => {
  const { ApiError } = await import('#lib/core/api/errors.js')
  throw new ApiError('m', 503)
}
const up = async () => {}

describe('a page load while the service cannot answer', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    sessionStorage.clear()
    sessionStorage.setItem('mountos_token', 't')
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it.each([
    ['the session check gives 503', async () => me(503), up],
    ['the session check has no connection', async () => { throw new TypeError('fetch failed') }, up],
    ['the account list gives 503', async () => me(200), down],
  ])('%s: keeps the session, and works after the service answers', async (_, session, accounts) => {
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(session)
    vi.stubGlobal('fetch', fetchMock)
    fetchAccounts.mockImplementation(accounts)
    // The auth store keeps its state in its module, so each case loads all modules again.
    const { cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/svelte')
    onTestFinished(cleanup)
    render((await import('./+layout.svelte')).default)

    await waitFor(() => expect(screen.getByText('Service is not available')).toBeInTheDocument())
    expect(screen.queryByText('Sign in required')).not.toBeInTheDocument()
    expect(sessionStorage.getItem('mountos_token')).toBe('t')

    fetchMock.mockImplementation(async () => me(200))
    fetchAccounts.mockImplementation(up)
    shell.mockClear()
    await fireEvent.click(screen.getByText('Try again'))
    await waitFor(() => expect(shell).toHaveBeenCalled())
    expect(screen.queryByText('Service is not available')).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.every(([url]) => url === '/api/me')).toBe(true)
  })
})
