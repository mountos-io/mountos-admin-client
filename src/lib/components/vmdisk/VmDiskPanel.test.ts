import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte'
import VmDiskPanel from './VmDiskPanel.svelte'

// sessions lets a test answer the session list itself. Unset, the shared answers below apply.
const hooks = vi.hoisted(() => ({
  sessions: null as null | ((path: string) => unknown),
  attached: null as null | ((path: string) => unknown),
}))

// The panel reads through the shared request function. The answers hold the
// wire shape: ids and sizes are strings and the last page has next "0".
vi.mock('#lib/core/stores/client.svelte.js', () => ({
  request: vi.fn(async (_method: string, path: string) => {
    if (path.endsWith('/disks') || path.includes('/disks?')) {
      return { items: [{ id: '5', generation: '2', size: '1073741824', headVersion: '9', kind: 'root' }], next: '0' }
    }
    if (path.includes('/sessions')) {
      if (path.includes('state=attached')) return hooks.attached ? hooks.attached(path) : { items: [{ id: '11', disk: '5', base: '1', host: '3', epoch: '4', mode: 'durable', state: 'attached', readOnly: false, createdAt: 1, updatedAt: 1 }], next: '0' }
      if (hooks.sessions) return hooks.sessions(path)
      return { items: [{ id: '11', disk: '5', base: '1', host: '3', epoch: '4', mode: 'durable', state: 'attached', readOnly: false, createdAt: 1, updatedAt: 1 }], next: '0' }
    }
    if (path.includes('/refs')) return { items: [], next: '0' }
    if (path.includes('/hosts')) return { hosts: [] }
    return {
      disks: [], versions: [], sessions: [], chunks: [], packs: [], liveLogicalBytes: '0', livePhysicalBytes: '0',
      packBytes: '0', packLiveBytes: '0', deadBytes: '0', deadShare: 0, dedupRatio: 0,
    }
  }),
}))

const session = (id: string) => ({ id, disk: '5', base: '1', host: '3', epoch: '4', mode: 'durable', state: 'attached', readOnly: false, createdAt: 1, updatedAt: 1 })

describe('VmDiskPanel wire shape', () => {
  it('shows the size of a disk and no load more on the last page', async () => {
    render(VmDiskPanel, { volumeId: 7, forkOptions: [{ value: 'main', label: 'main' }], canWrite: false, canOperate: false })
    expect(await screen.findByText('1 GB')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Load more disks/ })).toBeNull()
    expect(screen.getByText('Disks (1)')).toBeInTheDocument()
  })
})

describe('VmDiskPanel live column', () => {
  it('reads attached sessions past the first page of the session table', async () => {
    hooks.sessions = () => ({ items: [{ ...session('30'), state: 'discarded' }], next: '0' })
    hooks.attached = (path: string) => {
      if (path.includes('after=a2')) return { items: [{ ...session('40'), host: '9' }], next: '0' }
      return { items: [], next: 'a2' }
    }
    try {
      render(VmDiskPanel, { volumeId: 7, forkOptions: [{ value: 'main', label: 'main' }], canWrite: false, canOperate: false })
      expect(await screen.findByText('epoch 4')).toBeInTheDocument()
      expect(screen.queryByText('None')).toBeNull()
    } finally {
      hooks.sessions = null
      hooks.attached = null
    }
  })
})

describe('VmDiskPanel fork switch', () => {
  it('drops a next page of the fork that was left', async () => {
    let resolveOld: (v: unknown) => void = () => {}
    hooks.sessions = (path: string) => {
      if (path.includes('/forks/dev/')) return { items: [session('21')], next: '0' }
      if (path.includes('after=c2')) return new Promise((r) => { resolveOld = r })
      return { items: [session('11')], next: 'c2' }
    }
    try {
      render(VmDiskPanel, { volumeId: 7, forkOptions: [{ value: 'main', label: 'main' }, { value: 'dev', label: 'dev' }], canWrite: true, canOperate: true })
      await fireEvent.click(await screen.findByRole('button', { name: 'Load more sessions' }))
      await fireEvent.click(screen.getByRole('button', { name: /main/ }))
      await fireEvent.click(await screen.findByRole('option', { name: 'dev' }))
      expect(await screen.findByRole('button', { name: 'Detach session 21' })).toBeInTheDocument()
      resolveOld({ items: [session('12')], next: '0' })
      await new Promise((r) => setTimeout(r, 0))
      expect(screen.queryByRole('button', { name: 'Detach session 12' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Detach session 21' })).toBeInTheDocument()
    } finally {
      hooks.sessions = null
    }
  })
})

describe('VmDiskPanel overlapping refreshes', () => {
  it('keeps the answer of the newer refresh when an older one ends last', async () => {
    let resolveOld: (v: unknown) => void = () => {}
    let lists = 0
    hooks.sessions = (path: string) => {
      if (path.includes('/detach') || path.includes('/discard')) return {}
      const n = ++lists
      if (n === 1) return { items: [session('11'), session('13')], next: '0' }
      if (n === 2) return new Promise((r) => { resolveOld = r })
      return { items: [], next: '0' }
    }
    try {
      render(VmDiskPanel, { volumeId: 7, forkOptions: [{ value: 'main', label: 'main' }], canWrite: true, canOperate: true })
      await fireEvent.click(await screen.findByRole('button', { name: 'Detach session 11' }))
      await fireEvent.click(await screen.findByRole('button', { name: 'Detach' }))
      await waitFor(() => expect(lists).toBe(2))
      await fireEvent.click(screen.getByRole('button', { name: 'Discard session 13' }))
      await fireEvent.click(await screen.findByRole('button', { name: 'Discard' }))
      await waitFor(() => expect(lists).toBe(3))
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Detach session 13' })).toBeNull())
      resolveOld({ items: [session('11')], next: '0' })
      await new Promise((r) => setTimeout(r, 0))
      expect(screen.queryByRole('button', { name: 'Detach session 11' })).toBeNull()
    } finally {
      hooks.sessions = null
    }
  })
})
