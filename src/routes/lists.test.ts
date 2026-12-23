import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'

vi.hoisted(() => { window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as never })
vi.mock('$app/navigation', () => ({ goto: vi.fn() }))
vi.mock('$app/state', () => ({ page: { params: { regionId: '3' }, url: new URL('http://localhost/x') } }))
vi.mock('#lib/core/stores/auth.svelte.js', () => ({ useAuth: () => ({ loading: false, can: () => true, guard: () => true, user: { role: 'superadmin' } }) }))
vi.mock('#lib/core/utils/toast.js', async (original) => ({ ...await original<object>(), showErrorToast: vi.fn() }))

import { useAccounts } from '#lib/core/stores/accounts.svelte.js'
import Dashboard from './+page.svelte'
import Accounts from './accounts/+page.svelte'
import Audit from './audit/+page.svelte'
import Nodes from './nodes/+page.svelte'
import Regions from './regions/+page.svelte'
import Clusters from './regions/[regionId]/clusters/+page.svelte'
import Storages from './storages/+page.svelte'
import Users from './users/+page.svelte'
import Volumes from './volumes/+page.svelte'

let down: boolean
beforeEach(() => {
  down = true
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', async (path: string) => {
    const list = path.includes('/service-nodes') || path.includes('/nodes') ? [] : { items: [], pagination: { page: 1, totalPages: 1, total: 0 }, nextCursor: null }
    return down
      ? new Response(JSON.stringify({ status: 'failure', message: 'no answer' }), { status: 502 })
      : new Response(JSON.stringify({ status: 'success', data: list }))
  })
  useAccounts().selectAccount(1)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each([
  ['accounts', Accounts], ['users', Users], ['regions', Regions], ['storages', Storages],
  ['volumes', Volumes], ['audit logs', Audit], ['nodes', Nodes], ['clusters', Clusters],
])('the list of %s says that it is empty only after a load', async (name, Page) => {
  const empty = new RegExp(`\\[ no ${name} \\]`)
  render(Page as typeof Users)
  expect(await screen.findByText('No answer')).toBeInTheDocument()
  expect(screen.queryByText(empty)).not.toBeInTheDocument()
  down = false
  await fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText(empty)).toBeInTheDocument()
  expect(screen.queryByText('No answer')).not.toBeInTheDocument()
})

it('the dashboard has a Retry for the numbers, the nodes and the recent activity', async () => {
  useAccounts().setFixedAccount({ id: 1, name: 'acme', isActive: true, locked: false } as never)
  render(Dashboard)
  expect(await screen.findByText('No answer')).toBeInTheDocument()
  down = false
  await fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('Recent Activity')).toBeInTheDocument()
  for (const text of ['The nodes did not load. No answer', 'No answer']) {
    const part = screen.getByText(text).closest('[role="alert"]')!.parentElement!
    await fireEvent.click(within(part).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.queryByText(text)).not.toBeInTheDocument())
  }
  expect(await screen.findByText('No recent activity')).toBeInTheDocument()
})
