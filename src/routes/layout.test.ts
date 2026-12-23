import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest'

const { fetchAccounts, shell, goto, page } = vi.hoisted(() => ({
  fetchAccounts: vi.fn(), shell: vi.fn(), goto: vi.fn(), page: { url: new URL('http://localhost/') },
}))

vi.mock('$app/navigation', () => ({ goto }))
vi.mock('$app/state', () => ({ page }))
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
    const button = screen.getByText('Try again')
    button.focus()
    await fireEvent.click(button)
    // The screen stays during the try, and its button shows the try and keeps the focus.
    expect(button).toHaveTextContent('Trying again...')
    expect(button).toHaveFocus()
    await waitFor(() => expect(shell).toHaveBeenCalled())
    expect(screen.queryByText('Service is not available')).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.every(([url]) => url === '/api/me')).toBe(true)
  })
})

describe('a sign-in token that the exchange does not accept', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    page.url = new URL('http://localhost/?token=x')
  })
  afterEach(() => { vi.unstubAllGlobals(); page.url = new URL('http://localhost/') })

  async function open(fetchMock: () => Promise<Response>) {
    vi.stubGlobal('fetch', fetchMock)
    const { cleanup, fireEvent, render, screen } = await import('@testing-library/svelte')
    onTestFinished(cleanup)
    render((await import('./+layout.svelte')).default)
    expect(await screen.findByRole('heading', { name: 'Sign-in failed' })).toBeInTheDocument()
    return { fireEvent, screen }
  }

  it('the way back to login removes the error screen', async () => {
    const { fireEvent, screen } = await open(async () => new Response('{"message":"invalid provider token"}', { status: 401 }))
    expect(screen.getByText('Invalid provider token')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
    await fireEvent.click(screen.getByRole('button', { name: 'Back to login' }))
    expect(goto).toHaveBeenCalledWith('/login')
    await vi.waitFor(() => expect(screen.queryByText('Sign-in failed')).not.toBeInTheDocument())
  })

  it('a server failure offers another try with the same token', async () => {
    const fetchMock = vi.fn(async (_url?: string, _init?: RequestInit) => new Response('{"message":"the service does not answer, try again"}', { status: 503 }))
    const { fireEvent, screen } = await open(fetchMock)
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(fetchMock.mock.calls[1][1]?.body).toBe('{"token":"x"}')
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
})
