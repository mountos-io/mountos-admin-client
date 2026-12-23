import { afterEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'

const browser = vi.hoisted(() => ({
  startRegistration: vi.fn(async () => ({ id: 'new' })),
  startAuthentication: vi.fn(async () => ({ id: 'old' })),
}))
vi.mock('@simplewebauthn/browser', () => browser)

import StepUpModal from './StepUpModal.svelte'
import { useWebAuthn } from '#lib/core/stores/webauthn.svelte.js'

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status })

// Answers as the server: the options need the step-up token t or the code 123456.
const serve = () => {
  const fetchMock = vi.fn(async (path: string, init: RequestInit) => {
    if (path.endsWith('/register/options')) {
      const proven = new Headers(init.headers).get('X-StepUp-Token') === 't' || init.body === '{"code":"123456"}'
      return proven ? json({ challenge: 'c' }) : json({ status: 'passkey-proof-required', message: init.body ? 'The code is not correct.' : 'Confirm your identity', codeAllowed: true }, 403)
    }
    if (path.endsWith('/authenticate/verify')) return json({ stepUpToken: JSON.parse(init.body as string).purpose === 'register' ? 't' : 'general' })
    return json({ id: 'new' })
  })
  vi.stubGlobal('fetch', fetchMock)
}

it('asks for the proof before the passkey dialog of the browser, and again after a wrong code', async () => {
  serve()
  render(StepUpModal)
  const added = useWebAuthn().registerCredential()
  for (const [text, code] of [['Confirm your identity', '000000'], ['The code is not correct.', '123456']]) {
    await waitFor(() => expect(screen.getByText(text)).toBeInTheDocument())
    expect(browser.startRegistration).not.toHaveBeenCalled()
    await fireEvent.input(screen.getByLabelText('Authenticator or backup code'), { target: { value: code } })
    await fireEvent.click(screen.getByText('Confirm'))
  }
  await added
  expect(browser.startRegistration).toHaveBeenCalledOnce()
})

it('at the limit of wrong codes offers the passkey, and no sign-in, which needs a code too', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => json({ status: 'passkey-proof-required', message: 'Too many wrong codes.', codeAllowed: false }, 429)))
  render(StepUpModal)
  const added = useWebAuthn().registerCredential().catch(() => 'cancelled')
  await waitFor(() => expect(screen.getByText('Too many wrong codes.')).toBeInTheDocument())
  expect(screen.queryByLabelText('Authenticator or backup code')).toBeNull()
  expect(screen.queryByText('Sign in again')).toBeNull()
  expect(screen.getByText('Use an existing passkey')).toBeInTheDocument()
  await fireEvent.click(screen.getByText('Cancel'))
  expect(await added).toBe('cancelled')
})

it('takes an existing passkey as the proof', async () => {
  serve()
  render(StepUpModal)
  const added = useWebAuthn().registerCredential()
  await waitFor(() => expect(screen.getByText('Use an existing passkey')).toBeInTheDocument())
  expect(browser.startAuthentication).not.toHaveBeenCalled()
  await fireEvent.click(screen.getByText('Use an existing passkey'))
  await added
  expect(browser.startRegistration).toHaveBeenCalledOnce()
})
