import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte'

const { page } = vi.hoisted(() => {
  window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as never
  return { page: { params: {} as Record<string, string>, url: new URL('http://localhost/x') } }
})
vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn() }))
vi.mock('$app/state', () => ({ page }))
vi.mock('#lib/core/stores/auth.svelte.js', () => ({ useAuth: () => ({ loading: false, can: () => true, guard: () => true, user: { role: 'superadmin' } }) }))
vi.mock('#lib/core/utils/toast.js', async (original) => ({ ...await original<object>(), showErrorToast: vi.fn() }))

import { useAccounts } from '#lib/core/stores/accounts.svelte.js'
import { useAlerts } from '#lib/core/stores/alerts.svelte.js'
import { useNodes } from '#lib/core/stores/nodes.svelte.js'
import { useSessions } from '#lib/core/stores/sessions.svelte.js'
import TreeTab from '#lib/components/volume-tree/TreeTab.svelte'
import Dashboard from './+page.svelte'
import Node from './nodes/[regionId]/[nodeId]/+page.svelte'
import Region from './regions/[regionId]/+page.svelte'
import Sessions from './sessions/+page.svelte'
import Volume from './volumes/[id]/+page.svelte'

type Answer = 'fail' | 'wait' | object
// The first path that matches gives the answer. All other requests give an empty list.
let answers: [RegExp, Answer][]
const summary = { byStatus: [{ status: 'active', count: 8 }, { status: 'connected', count: 9 }], byPlatform: [], byOsName: [], degradedCount: 0, regionCount: 1, volumeCount: 1, hostCount: 1 }

const volume: [RegExp, object] = [/volumes\/1(\?|$)/, { id: 1, name: 'v', volumeType: 'volume', isActive: true, createdAt: 1_700_000_000, region: { id: 1, name: 'r' }, storage: { id: 1, name: 's' }, account: { id: 1, name: 'a' }, retention: { dataDays: 30, graceDays: 7, forkGraceDays: 7, eventLogDays: 7 } }]

beforeEach(() => {
  answers = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('fetch', async (path: string) => {
    const answer = answers.find(([re]) => re.test(path))?.[1] ?? { items: [], pagination: { page: 1, totalPages: 1, total: 0 }, nextCursor: null }
    if (answer === 'wait') return new Promise(() => {})
    return answer === 'fail'
      ? new Response(JSON.stringify({ status: 'failure', message: 'no answer' }), { status: 502 })
      : new Response(JSON.stringify({ status: 'success', data: answer }))
  })
  useAccounts().setFixedAccount({ id: 1, name: 'acme', isActive: true, locked: false } as never)
})
afterEach(() => {
  useAlerts().reset()
  useSessions().reset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('the dashboard says that there are no active alerts only after a count', async () => {
  answers = [[/alerts\/count/, 'fail'], [/service-nodes|\/nodes/, []]]
  render(Dashboard)
  await useAlerts().fetchCount()
  const text = 'The alert counts did not load. No answer'
  const part = (await screen.findByText(text)).closest('[role="alert"]')!.parentElement!
  expect(screen.queryByText(/No active alerts/)).not.toBeInTheDocument()

  answers[0][1] = { activeCount: 0, warningCount: 0, criticalCount: 0, recent: 0 }
  await fireEvent.click(within(part).getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText(/No active alerts/)).toBeInTheDocument()

  answers[0][1] = 'fail'
  await useAlerts().fetchCount()
  expect(await screen.findByText(text)).toBeInTheDocument()
  expect(screen.queryByText(/No active alerts/)).not.toBeInTheDocument()
})

it('the total of live sessions and the number of results have one source each', async () => {
  answers = [[/client-sessions\/summary/, summary], [/client-sessions/, 'fail']]
  render(Sessions)
  expect(await screen.findByText('/17')).toBeInTheDocument()
  await waitFor(() => expect(useSessions().error).toBeTruthy())
  expect(screen.queryByText(/\d+ results?$/)).not.toBeInTheDocument()
  answers.pop()
  await useSessions().fetchAllSessions(1)
  expect(await screen.findByText('0 results')).toBeInTheDocument()
  expect(screen.getByText('/17')).toBeInTheDocument()
})

it('the number of results of one filter does not show for another filter', async () => {
  const store = useSessions()
  answers = [[/client-sessions\/summary/, summary], [/client-sessions/, { items: [], pagination: { page: 1, totalPages: 1, total: 26 } }]]
  await store.fetchAllSessions(1)
  expect(store.listTotal).toBe(26)
  answers[1][1] = 'wait'
  store.setStatusFilter('expired')
  expect(store.listTotal).toBeNull()
  expect(store.summary.total).toBe(17)
})

it('the session counts of one account do not show for another account', async () => {
  const store = useSessions()
  answers = [[/client-sessions\/summary/, summary]]
  await store.fetchAllSessions(1)
  expect(store.summary.total).toBe(17)
  answers = [[/client-sessions\/summary/, 'fail']]
  await store.fetchAllSessions(1)
  expect(store.summary.total).toBe(17)
  await store.fetchAllSessions(2)
  expect(store.summaryLoaded).toBe(false)
  expect(store.summaryError).toBeTruthy()
})

it('the nodes of one region or cluster do not show for another', async () => {
  const store = useNodes()
  answers = [[/nodes/, [{ nodeId: 'n1' }]]]
  await store.fetchNodes(1).catch(() => {})
  expect(store.nodes).toHaveLength(1)
  answers = [[/nodes/, 'fail']]
  await store.fetchNodes(1).catch(() => {})
  expect(store.nodes).toHaveLength(1)
  await store.fetchNodes(1, { metadataClusterId: 5 }).catch(() => {})
  expect(store.nodes).toHaveLength(0)
  answers = [[/nodes/, [{ nodeId: 'n1' }]]]
  await store.fetchNodes(1).catch(() => {})
  answers = [[/nodes/, 'fail']]
  await store.fetchNodes(2).catch(() => {})
  expect(store.nodes).toHaveLength(0)
})

it('the oldest snapshot of a volume is not known until the forks load', async () => {
  page.params = { id: '1' }
  answers = [
    [/forks/, 'fail'],
    volume,
  ]
  render(Volume)
  const text = 'The forks did not load, so the oldest snapshot is not known. No answer'
  const part = (await screen.findByText(text)).closest('[role="alert"]')!.parentElement!
  expect(screen.getByText('Unknown')).toBeInTheDocument()
  answers[0][1] = []
  await fireEvent.click(within(part).getByRole('button', { name: 'Retry' }))
  await waitFor(() => {
    expect(screen.queryByText('Unknown')).not.toBeInTheDocument()
    expect(screen.queryByRole('status', { name: 'Loading the oldest snapshot' })).not.toBeInTheDocument()
  })
  expect(screen.queryByText(text)).not.toBeInTheDocument()
})

it('the nodes of a cluster do not show while the nodes of another load', async () => {
  const store = useNodes()
  answers = [[/nodes/, [{ nodeId: 'n1' }]]]
  await store.fetchNodes(1, { metadataClusterId: 5 })
  answers = [[/nodes/, 'wait']]
  void store.fetchNodes(1, { metadataClusterId: 5 })
  expect(store.nodes).toHaveLength(1)
  void store.fetchNodes(1, { metadataClusterId: 6 })
  expect(store.nodes).toHaveLength(0)
})

it('the active sessions of a volume are only the live sessions', async () => {
  page.params = { id: '1' }
  page.url = new URL('http://localhost/volumes/1?tab=sessions')
  answers = [volume, [/exclusive-grants/, { grants: [], truncated: false }]]
  const paths: string[] = []
  const plain = globalThis.fetch
  vi.stubGlobal('fetch', (path: string) => { paths.push(path); return plain(path) })
  render(Volume)
  await waitFor(() => expect(paths.some((p) => /client-sessions\/list/.test(p))).toBe(true))
  expect(paths.find((p) => /client-sessions\/list/.test(p))).toMatch(/isActive=true/)
  page.url = new URL('http://localhost/x')
})

it('a folder that did not load is not an empty folder', async () => {
  answers = [[/tree/, 'fail']]
  render(TreeTab, { volumeId: 1, volume: volume[1] as never, forks: [] })
  expect((await screen.findAllByText(/[Nn]o answer/)).length).toBeGreaterThan(0)
  expect(screen.queryByText(/Empty directory/)).not.toBeInTheDocument()
})

it('the region does not say that it has no activity before the logs load', async () => {
  page.params = { regionId: '1' }
  answers = [
    [/clusters/, 'wait'],
    [/nodes/, [{ nodeId: 'n1', serviceType: 'dataserv', status: 'healthy', isActive: true, lastHeartbeatAt: 1 }]],
    [/regions\/1(\?|$)/, { id: 1, name: 'us-east', isActive: true }],
  ]
  render(Region)
  await waitFor(() => expect(useNodes().nodes).toHaveLength(1))
  expect(await screen.findByText('Region Audit Log')).toBeInTheDocument()
  expect(screen.queryByText('No regional audit activity')).not.toBeInTheDocument()
})

it('the alert count of a node is its total, and is unknown after a failure', async () => {
  page.params = { regionId: '1', nodeId: 'n1' }
  answers = [
    [/alerts\/list/, { items: [{ id: 1, title: 'a', severity: 1, category: 'x', createdAt: 1, isActive: true }], pagination: { page: 1, totalPages: 2, total: 24 } }],
    [/nodes(\?|$)/, [{ nodeId: 'n1', regionId: 1, serviceType: 'dataserv', status: 'healthy', isActive: true, lastHeartbeatAt: 1 }]],
    [/history/, { samples: [], intervalMs: 60000 }],
    [/\/stats/, Object('uptime_seconds 86400\n\n# Runtime\ngoroutines 210')],
  ]
  const { unmount } = render(Node)
  expect(await screen.findByRole('tab', { name: /Alerts.*\[24\]/ })).toBeInTheDocument()
  unmount()
  answers[0][1] = 'fail'
  render(Node)
  expect(await screen.findByRole('tab', { name: /Alerts.*count unknown/ })).toBeInTheDocument()
})
