import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'

// jsdom has no matchMedia, and the preferences read it when the module loads.
vi.hoisted(() => { window.matchMedia = (() => ({ matches: false, addEventListener: () => {} })) as never })

import SettingsModal from './SettingsModal.svelte'
import { useLicense } from '#lib/core/stores/license.svelte.js'
import { useSettingsModal } from '#lib/stores/settings-modal.svelte.js'

const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
let routes: Record<string, () => Response>

beforeEach(() => {
  routes = {}
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const path = new URL(input instanceof Request ? input.url : input, 'http://localhost').pathname
    return routes[path]?.() ?? json({ status: 'failure', message: 'not found' }, 404)
  }))
})
afterEach(() => { useSettingsModal().close(); vi.unstubAllGlobals() })

it('shows a license without dates', async () => {
  routes['/api/v1/license'] = () => json({ status: 'success', data: {
    licenseId: 'free', licensee: 'Free', licenseType: 'free', contact: 'c', status: 'valid', issuedAt: '', expiresAt: '',
    daysRemaining: 0, graceEndsAt: '', graceDaysLeft: 0, expiredAccessEndsAt: '', expiredAccessDaysLeft: 0,
    maxNodes: 0, maxVolumes: 0, maxUsers: 0, maxAccounts: 0, maxRegions: 0, maxStorageBytes: 0, unlimitedStorage: true,
  } })
  await useLicense().fetchLicense()
  useSettingsModal().show('license')
  render(SettingsModal)
  const value = (term: string) => screen.getByText(term).nextElementSibling?.textContent?.trim()
  await waitFor(() => expect(screen.getByText('Expires')).toBeInTheDocument())
  expect([value('Issued'), value('Expires')]).toEqual(['n/a', 'Never'])
})

it.each([[true, 'Two-Factor Authentication'], [false, 'Theme']])('keeps the Security tab with a retry when its status fails, then portal user %s', async (isPortalUser, shown) => {
  let calls = 0
  routes['/api/auth/local/config'] = () => json({ enabled: true })
  routes['/api/webauthn/credentials'] = () => json([])
  routes['/api/auth/local/totp/status'] = () => { calls++; return json({ status: 'failure', message: 'rate limit exceeded' }, 429) }
  useSettingsModal().show()
  render(SettingsModal)
  await fireEvent.click(await screen.findByRole('tab', { name: 'Security' }))
  expect(await screen.findByText('Cannot load the security settings: Rate limit exceeded')).toBeInTheDocument()
  expect(calls).toBe(1)
  routes['/api/auth/local/totp/status'] = () => json({ isPortalUser, totpEnabled: false })
  await fireEvent.click(screen.getByText('Retry'))
  expect(await screen.findByText(shown)).toBeInTheDocument()
  expect(screen.queryAllByRole('tab', { name: 'Security' })).toHaveLength(isPortalUser ? 1 : 0)
})

it('tells passkeys with the same name apart, and renames one', async () => {
  const label = 'Chrome on macOS'
  routes['/api/auth/local/config'] = () => json({ enabled: false })
  routes['/api/webauthn/credentials'] = () => json([
    { id: 'a', label, createdAt: '2026-01-02T10:00:00Z', lastUsedAt: '2026-03-04T10:00:00Z' },
    { id: 'b', label, createdAt: '2026-01-02T11:00:00Z', lastUsedAt: '2026-05-06T10:00:00Z' },
  ])
  const renamed = vi.fn(() => json({ status: 'ok' }))
  routes['/api/webauthn/credentials/b'] = renamed
  useSettingsModal().show('security')
  render(SettingsModal)
  await waitFor(() => expect(screen.getAllByText(/^Last used /)).toHaveLength(2))
  expect(new Set(screen.getAllByText(/^Last used /).map(e => e.textContent)).size).toBe(2)

  await fireEvent.click(screen.getAllByRole('button', { name: `Rename ${label}` })[1])
  await fireEvent.input(screen.getByLabelText('Passkey name'), { target: { value: ' Work laptop ' } })
  await fireEvent.click(screen.getByText('Save'))
  expect(await screen.findByText('Work laptop')).toBeInTheDocument()
  expect(screen.getAllByText(label)).toHaveLength(1)
  const call = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH')!
  expect(call[1]!.body).toBe('{"label":"Work laptop"}')
})

it('says that the passkeys did not load, and loads them on Retry', async () => {
  routes['/api/auth/local/config'] = () => json({ enabled: false })
  routes['/api/webauthn/credentials'] = () => json({ message: 'the service does not answer, try again' }, 503)
  useSettingsModal().show('security')
  render(SettingsModal)
  expect(await screen.findByText('The service does not answer, try again')).toBeInTheDocument()
  routes['/api/webauthn/credentials'] = () => json([{ id: 'a', label: 'Laptop', createdAt: '2026-01-02T10:00:00Z', lastUsedAt: '' }])
  await fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('Laptop')).toBeInTheDocument()
  expect(screen.queryByText('The service does not answer, try again')).not.toBeInTheDocument()
})

it('puts the focus in the name field of a passkey, and back on Rename after Escape', async () => {
  routes['/api/auth/local/config'] = () => json({ enabled: false })
  routes['/api/webauthn/credentials'] = () => json([{ id: 'a', label: 'Laptop', createdAt: '2026-01-02T10:00:00Z', lastUsedAt: '' }])
  useSettingsModal().show('security')
  render(SettingsModal)
  const rename = await screen.findByRole('button', { name: 'Rename Laptop' })
  rename.focus()
  await fireEvent.click(rename)
  await waitFor(() => expect(screen.getByLabelText('Passkey name')).toHaveFocus())
  await fireEvent.keyDown(screen.getByLabelText('Passkey name'), { key: 'Escape' })
  await waitFor(() => expect(screen.getByRole('button', { name: 'Rename Laptop' })).toHaveFocus())
  expect(screen.getByText('Application settings')).toBeInTheDocument()
})

it('lets the keyboard scroll the Shortcuts panel, which has no control', async () => {
  useSettingsModal().show('shortcuts')
  render(SettingsModal)
  const panel = screen.getByRole('tabpanel', { name: 'Shortcuts' })
  expect(panel.querySelector('button, input, select, textarea, a[href]')).toBeNull()
  expect(panel.tabIndex).toBe(0)
})
