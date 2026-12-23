import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte'

vi.mock('$app/navigation', () => ({ goto: vi.fn() }))
vi.mock('$app/state', () => ({ page: { params: { id: '7' }, url: new URL('http://localhost/x/7') } }))
vi.mock('#lib/core/stores/auth.svelte.js', () => ({
  useAuth: () => ({ loading: false, can: (resource: string) => resource !== 'auditLogs', user: { role: 'superadmin', username: 'root' } }),
}))
vi.mock('#lib/core/utils/toast.js', async (original) => ({ ...await original<object>(), showErrorToast: vi.fn(), showSuccessToast: vi.fn() }))

import UserPage from './users/[id]/+page.svelte'
import AccountPage from './accounts/[id]/+page.svelte'
import { showErrorToast, showSuccessToast } from '#lib/core/utils/toast.js'

const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status })
const ok = (data: object) => json({ status: 'success', data })
const fail = (status: number, message: string) => json({ status: 'failure', message }, status)

let active: boolean
let deactivate: () => Response
let sent: number
beforeEach(() => {
  active = true
  sent = 0
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const path = new URL(input, 'http://localhost').pathname
    if (init?.method === 'POST' && path.endsWith('/deactivate')) { sent++; return deactivate() }
    if (path === '/api/v1/users/7') return active ? ok({ id: 7, accountId: 1, username: 'mem', email: 'm@example.com', name: 'M', isActive: true }) : fail(404, 'user not found')
    if (path === '/api/v1/accounts/7') return ok({ id: 7, name: 'acc', isActive: active, locked: false, quotaLimit: 0, quotaExcessPct: 0, totalVolume: 0, createdAt: '2026-01-01T00:00:00Z' })
    return fail(429, 'rate limit exceeded')
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

async function confirmDeactivation() {
  await fireEvent.click(await screen.findByRole('button', { name: 'Deactivate' }))
  await fireEvent.click(await screen.findByText('Confirm'))
}
const dialogClosed = () => waitFor(() => expect(screen.queryByText(/^(Confirm|Processing...)$/)).not.toBeInTheDocument())

it('a deactivation of a user that misses a region shows the user as inactive and can be sent again', async () => {
  deactivate = () => { active = false; return fail(500, 'keys are not deleted in 1 of 2 regions') }
  render(UserPage)
  await confirmDeactivation()
  expect(await screen.findByText(/keys are not deleted in 1 of 2 regions/)).toBeInTheDocument()
  expect(screen.queryByText('Active')).not.toBeInTheDocument()
  await dialogClosed()

  deactivate = () => ok({ id: 7 })
  await fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(showSuccessToast).toHaveBeenCalledWith('User deactivated'))
  expect(screen.queryByText(/keys are not deleted/)).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Deactivate Again' })).toBeInTheDocument()
  expect(sent).toBe(2)
})

it('a deactivation of a user that changes nothing keeps the user active', async () => {
  deactivate = () => fail(500, 'failed to deactivate user')
  render(UserPage)
  await confirmDeactivation()
  expect(await screen.findByText('Confirm')).toBeInTheDocument() // the dialog stays for another try
  expect(sent).toBe(1)
  expect(await screen.findByText('Active')).toBeInTheDocument()
  expect(screen.queryByText(/not complete/)).not.toBeInTheDocument()
})

it.each([
  ['with a failed refresh of the account list', () => ok({ id: 7 })],
  ['with a lost answer', () => fail(502, 'no answer')],
])('a stored deactivation of an account %s shows the account as inactive', async (_, answer) => {
  deactivate = () => { active = false; return answer() }
  render(AccountPage)
  await confirmDeactivation()
  await dialogClosed()
  expect(screen.getByText('Inactive')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Deactivate' })).not.toBeInTheDocument()
  expect(vi.mocked(showErrorToast).mock.calls.every(([m]) => m !== 'rate limit exceeded')).toBe(true)
})
