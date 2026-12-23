import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/svelte'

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
