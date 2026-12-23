import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/svelte'

const { page } = vi.hoisted(() => {
  window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as never
  return { page: { params: {} as Record<string, string>, url: new URL('http://localhost/x') } }
})
vi.mock('$app/navigation', () => ({ goto: vi.fn() }))
vi.mock('$app/state', () => ({ page }))
vi.mock('#lib/core/stores/auth.svelte.js', () => ({ useAuth: () => ({ loading: false, can: () => true, guard: () => true, user: { role: 'superadmin' } }) }))
vi.mock('#lib/core/utils/toast.js', async (original) => ({ ...await original<object>(), showErrorToast: vi.fn() }))

import { useAccounts } from '#lib/core/stores/accounts.svelte.js'
import Account from './accounts/[id]/+page.svelte'
import Node from './nodes/[regionId]/[nodeId]/+page.svelte'
import Region from './regions/[regionId]/+page.svelte'
import RegionEdit from './regions/[regionId]/edit/+page.svelte'
import Cluster from './regions/[regionId]/clusters/[clusterId]/+page.svelte'
import Session from './sessions/[id]/+page.svelte'
import Storage from './storages/[id]/+page.svelte'
import User from './users/[id]/+page.svelte'
import Volume from './volumes/[id]/+page.svelte'

let status: number
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ status: 'failure', message: 'no answer' }), { status }))
  useAccounts().selectAccount(1)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each([
  ['user', User, { id: '1' }], ['account', Account, { id: '1' }], ['storage', Storage, { id: '1' }],
  ['volume', Volume, { id: '1' }], ['session', Session, { id: '1' }], ['node', Node, { regionId: '1', nodeId: 'n1' }],
  ['region', Region, { regionId: '1' }], ['region', RegionEdit, { regionId: '1' }],
  ['cluster', Cluster, { regionId: '1', clusterId: '1' }],
])('the page of one %s says that it is not found only for a 404', async (noun, Page, params) => {
  const missing = `[ ${noun} not found ]`
  page.params = params
  status = 502
  render(Page as typeof User)
  expect((await screen.findAllByText(/[Nn]o answer$/)).length).toBeGreaterThan(0)
  expect(screen.queryByText(missing)).not.toBeInTheDocument()
  status = 404
  await fireEvent.click(screen.getAllByRole('button', { name: 'Retry' })[0])
  expect(await screen.findByText(missing)).toBeInTheDocument()
})
