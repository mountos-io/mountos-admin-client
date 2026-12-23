import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'

const { page } = vi.hoisted(() => ({ page: { url: new URL('http://localhost/login') } }))
vi.mock('$app/navigation', () => ({ goto: vi.fn() }))
vi.mock('$app/state', () => ({ page }))
vi.mock('#lib/stores/preferences.svelte.js', () => ({ usePreferences: () => ({ defaultAccountId: null }) }))
vi.mock('#lib/components/layout/Shell.svelte', () => ({ default: () => {} }))

import LocalLoginForm from '#lib/components/auth/LocalLoginForm.svelte'
import InviteAccept from '../../../routes/invite/accept/+page.svelte'
import Layout from '../../../routes/+layout.svelte'

const type = (label: string | RegExp, value: string) => fireEvent.input(screen.getByLabelText(label), { target: { value } })
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))

async function password() {
  render(LocalLoginForm)
  await type('Email', 'b@example.com')
  await type('Password', 'password-of-b')
  await click('Sign in')
}

const ways: [string, string, Record<string, object>, () => Promise<unknown>, string | null][] = [
  ['a password', '/login', { '/api/auth/local/login': { token: 'b' } }, password, null],
  ['a code', '/login', { '/api/auth/local/login': { status: 'mfa_required', challengeId: 'c', totpEnabled: true }, '/api/auth/local/mfa/verify': { token: 'b' } }, async () => {
    await password()
    await waitFor(() => screen.getByLabelText(/code/i))
    await type(/code/i, '123456')
    await click(/verify/i)
  }, null],
  ['an invite', '/invite/accept?token=i', { '/api/auth/local/invite/accept': { token: 'b' } }, async () => {
    render(InviteAccept)
    await type('Password', 'password-of-b')
    await click('Activate account')
  }, null],
  ['a provider token', '/?token=p', { '/api/auth/exchange': { token: 'b' } }, async () => { render(Layout) }, 'b'],
]

describe('a sign-in in a tab that has the session of another user', () => {
  const replace = vi.fn()
  const removeItem = vi.fn()
  beforeEach(() => {
    replace.mockClear()
    removeItem.mockClear()
    vi.stubGlobal('location', { ...window.location, replace })
    sessionStorage.setItem('mountos_token', 'a')
    sessionStorage.setItem('mountos_refresh', 'a')
    vi.stubGlobal('localStorage', { removeItem })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it.each(ways)('with %s: drops the old tokens and data, and loads the page again', async (_, url, answers, signIn, token) => {
    page.url = new URL(url, 'http://localhost')
    const failed = { status: 'failure' }
    vi.stubGlobal('fetch', async (path: string) => new Response(JSON.stringify(answers[path] ?? failed), { status: answers[path] ? 200 : 404 }))
    await signIn()
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/'))
    expect(sessionStorage.getItem('mountos_token')).toBe(token)
    expect(sessionStorage.getItem('mountos_refresh')).toBe(null)
    expect(removeItem).toHaveBeenCalledWith('mountos.userCache')
  })
})
