import { afterEach, expect, it, vi } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/svelte'

vi.hoisted(() => {
  window.matchMedia = ((media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} })) as never
})

import { Toaster } from 'svelte-sonner'
import { authAdapter } from '#lib/config/auth.js'
import { useAuth } from './auth.svelte.js'

afterEach(() => { vi.restoreAllMocks() })

it('a sign-out that fails keeps the user and offers another try, which signs out', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(authAdapter, 'getUser').mockResolvedValue({ id: 'u', name: 'n', role: 'superadmin', capabilities: {} } as never)
  const adapterSignOut = vi.spyOn(authAdapter, 'signOut').mockImplementationOnce(async () => { await new Promise(resolve => setTimeout(resolve, 50)); throw new Error('503') }).mockResolvedValue()
  render(Toaster)
  const auth = useAuth()
  await auth.init()
  const signOut = auth.signOut()
  expect(await screen.findByText('Signing out...')).toBeInTheDocument()
  await signOut
  expect(auth.user?.id).toBe('u')
  await waitFor(() => expect(screen.getByText(/your session can still be open/)).toBeInTheDocument())
  await fireEvent.click(screen.getByText('Try again'))
  await waitFor(() => expect(auth.user).toBeNull())
  expect(adapterSignOut).toHaveBeenCalledTimes(2)
})
