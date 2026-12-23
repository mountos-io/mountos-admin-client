import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'

vi.mock('$app/navigation', () => ({ goto: vi.fn() }))
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/login') } }))

import ForgotPage from './password/forgot/+page.svelte'
import LoginPage from './login/+page.svelte'

const JSON_TYPE = { headers: { 'content-type': 'application/json' } }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, ...JSON_TYPE })
const answer = (fn: (url: string) => Promise<Response>) => vi.stubGlobal('fetch', vi.fn(fn))

beforeEach(() => { sessionStorage.clear() })
afterEach(() => { vi.unstubAllGlobals() })

async function askForLink() {
  await fireEvent.input(screen.getByLabelText('Email'), { target: { value: 'a@example.com' } })
  await fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }))
}

it.each([
  ['a 503', async () => json({ message: 'the service does not answer, try again' }, 503)],
  ['a 500', async () => json({ message: 'internal error' }, 500)],
  ['a rate limit', async () => json({ message: 'rate limit exceeded' }, 429)],
  ['no connection', async () => { throw new TypeError('Failed to fetch') }],
])('forgot password with %s gives the same error, and does not say that a link was sent', async (_, fetchImpl) => {
  answer(fetchImpl)
  render(ForgotPage)
  await askForLink()
  expect(await screen.findByRole('alert')).toHaveTextContent(/^The reset link was not requested\. Try again in a moment\.$/)
  expect(screen.queryByText(/reset link is on its way/)).not.toBeInTheDocument()

  answer(async () => json({ status: 'ok' }))
  await fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }))
  expect(await screen.findByText(/reset link is on its way/)).toHaveFocus()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('the login page shows an error and Retry while the server does not answer', async () => {
  answer(async () => json({ message: 'the service does not answer, try again' }, 503))
  render(LoginPage)
  expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
  expect(await screen.findByRole('alert')).toHaveTextContent('The service does not answer, try again')
  answer(async () => json({ enabled: true }))
  await fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByLabelText('Password')).toBeInTheDocument()
})

it('the login page takes the app page as the answer of a server without local login', async () => {
  answer(async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }))
  render(LoginPage)
  expect(await screen.findByText('Authentication Required')).toBeInTheDocument()
})

it('the code field has the focus after the password step', async () => {
  answer(async (url) => json(url.endsWith('/config') ? { enabled: true } : { status: 'mfa_required', challengeId: 'c', totpEnabled: true, hasPasskey: true }))
  render(LoginPage)
  await fireEvent.input(await screen.findByLabelText('Email'), { target: { value: 'a@example.com' } })
  await fireEvent.input(screen.getByLabelText('Password'), { target: { value: 'p' } })
  await fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
  await waitFor(() => expect(screen.getByLabelText('Authenticator or backup code')).toHaveFocus())
})
