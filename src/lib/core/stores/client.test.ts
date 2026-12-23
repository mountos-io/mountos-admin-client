import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/svelte'

vi.hoisted(() => {
  window.matchMedia = ((media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} })) as never
})
vi.mock('#lib/core/api/localauth.js', () => ({ fetchLocalLoginEnabled: async () => true }))

import { Toaster } from 'svelte-sonner'
import { authAdapter } from '#lib/config/auth.js'
import { handleApiError } from '#lib/core/utils/toast.js'
import LoginPage from '../../../routes/login/+page.svelte'
import { useAuth } from './auth.svelte.js'
import { api } from './client.svelte.js'

const answer = (status: number, message: string) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ status: 'failure', message }), { status }))
const ENDED = /Your session ended/

beforeEach(() => {
  sessionStorage.clear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('requests that fail together with the same error give one message', async () => {
  answer(502, 'The service does not answer.')
  render(Toaster)
  await Promise.all([api.users.get(1), api.users.get(2), api.accounts.get(1)].map(p => p.catch(handleApiError)))
  await waitFor(() => expect(screen.getAllByText('The service does not answer.')).toHaveLength(1))
})

it('a session that ended somewhere else shows the reason on the login page, one time', async () => {
  answer(401, 'unauthorized')
  const signIn = vi.spyOn(authAdapter, 'signIn').mockResolvedValue()
  await expect(api.users.get(1)).rejects.toThrow('unauthorized')
  expect(signIn).toHaveBeenCalledOnce()
  const { unmount } = render(LoginPage)
  expect(await screen.findByText(ENDED)).toBeInTheDocument()
  unmount()
  render(LoginPage)
  expect(await screen.findByLabelText('Email')).toBeInTheDocument()
  expect(screen.queryByText(ENDED)).not.toBeInTheDocument()
})

it('a request that is refused during a sign-out gives no reason on the login page', async () => {
  answer(401, 'unauthorized')
  vi.spyOn(authAdapter, 'signIn').mockResolvedValue()
  vi.spyOn(authAdapter, 'signOut').mockResolvedValue()
  await useAuth().signOut()
  await expect(api.users.get(1)).rejects.toThrow('unauthorized')
  render(LoginPage)
  expect(await screen.findByLabelText('Email')).toBeInTheDocument()
  expect(screen.queryByText(ENDED)).not.toBeInTheDocument()
})
