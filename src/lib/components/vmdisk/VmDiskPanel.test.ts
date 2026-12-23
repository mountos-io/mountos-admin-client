import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte'
import { ApiError } from '#lib/core/api/errors.js'
import { request } from '#lib/core/stores/client.svelte.js'
import VmDiskPanel from './VmDiskPanel.svelte'

// sessions lets a test answer the session list itself. Unset, the shared answers below apply.
const hooks = vi.hoisted(() => ({
  grow: null as null | ((body: unknown) => unknown),
  sessions: null as null | ((path: string) => unknown),
  attached: null as null | ((path: string) => unknown),
}))

// The panel reads through the shared request function. The answers hold the
// wire shape: ids and sizes are strings and the last page has next "0".
vi.mock('#lib/core/stores/client.svelte.js', () => ({
  request: vi.fn(async (_method: string, path: string, body?: unknown) => {
    if (path.endsWith('/grow')) return hooks.grow ? hooks.grow(body) : { diskId: '5', size: '0' }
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

describe('VmDiskPanel after a failed load', () => {
  it('shows no count of disks or sessions', async () => {
    hooks.attached = () => { throw new Error('no answer') }
    try {
      render(VmDiskPanel, { volumeId: 7, forkOptions: [{ value: 'main', label: 'main' }], canWrite: false, canOperate: false })
      expect(await screen.findByText('The disks did not load.')).toBeInTheDocument()
      expect(screen.getByText('The sessions did not load.')).toBeInTheDocument()
      expect(screen.queryByText(/^(Disks|Sessions) \(/)).toBeNull()
    } finally {
      hooks.attached = null
    }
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

describe('VmDiskPanel grow', () => {
  const props = { volumeId: 7, forkOptions: [{ value: 'main', label: 'main' }], canWrite: true, canOperate: false }
  const growCalls = () => vi.mocked(request).mock.calls.filter((c) => String(c[1]).endsWith('/grow'))

  it('hides Grow when the caller cannot write', async () => {
    render(VmDiskPanel, { ...props, canWrite: false })
    await screen.findByText('1 GB')
    expect(screen.queryByRole('button', { name: 'Grow disk 5' })).toBeNull()
  })

  it('refuses a size that is not larger than the current size', async () => {
    vi.mocked(request).mockClear()
    render(VmDiskPanel, props)
    await fireEvent.click(await screen.findByRole('button', { name: 'Grow disk 5' }))
    const input = await screen.findByLabelText('New size (GiB)')
    await fireEvent.input(input, { target: { value: '1' } })
    expect(screen.getByRole('button', { name: 'Grow disk' })).toBeDisabled()
    await fireEvent.input(input, { target: { value: '1.5' } })
    expect(screen.getByRole('button', { name: 'Grow disk' })).toBeDisabled()
    expect(growCalls()).toHaveLength(0)
  })

  it('sends the size in bytes and reloads the disks', async () => {
    vi.mocked(request).mockClear()
    hooks.grow = () => ({ diskId: '5', size: '2147483648' })
    try {
      render(VmDiskPanel, props)
      await fireEvent.click(await screen.findByRole('button', { name: 'Grow disk 5' }))
      await fireEvent.input(await screen.findByLabelText('New size (GiB)'), { target: { value: '2' } })
      await fireEvent.click(screen.getByRole('button', { name: 'Grow disk' }))
      await waitFor(() => expect(growCalls()).toHaveLength(1))
      expect(growCalls()[0][2]).toEqual({ newSize: '2147483648' })
      await waitFor(() => expect(screen.queryByLabelText('New size (GiB)')).toBeNull())
      const listCalls = vi.mocked(request).mock.calls.filter((c) => String(c[1]).includes('/disks?'))
      expect(listCalls.length).toBeGreaterThan(1)
    } finally {
      hooks.grow = null
    }
  })

  it('shows the server refusal and the attached session on 409', async () => {
    const msg = 'The disk is attached to a session; detach it and try again later'
    vi.mocked(request).mockClear()
    hooks.grow = () => { throw new ApiError(msg.replace('The', 'the'), 409) }
    try {
      render(VmDiskPanel, props)
      await fireEvent.click(await screen.findByRole('button', { name: 'Grow disk 5' }))
      await fireEvent.input(await screen.findByLabelText('New size (GiB)'), { target: { value: '2' } })
      await fireEvent.click(screen.getByRole('button', { name: 'Grow disk' }))
      const alert = (await screen.findByText(msg)).closest('[role="alert"]') as HTMLElement
      expect(alert).toHaveTextContent('Session 11 on host 3')
      expect(screen.getByRole('link', { name: 'Go to sessions' })).toHaveAttribute('href', '#vmdisk-sessions')
      expect(growCalls()).toHaveLength(1)
    } finally {
      hooks.grow = null
    }
  })

  it('announces why a size is invalid and ties the message to the input', async () => {
    render(VmDiskPanel, props)
    await fireEvent.click(await screen.findByRole('button', { name: 'Grow disk 5' }))
    const input = await screen.findByLabelText('New size (GiB)')
    expect(screen.queryByRole('alert')).toBeNull()
    await fireEvent.input(input, { target: { value: '1' } })
    const small = await screen.findByRole('alert')
    expect(small).toHaveTextContent('larger than the current size')
    expect(input.getAttribute('aria-describedby')).toContain(small.id)
    expect(input).toBeInvalid()
    await fireEvent.input(input, { target: { value: '1.5' } })
    expect(await screen.findByRole('alert')).toHaveTextContent('whole number')
    await fireEvent.input(input, { target: { value: '2' } })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(input).toBeValid()
  })

  it('gives row actions a 44 px touch target on coarse pointers', async () => {
    render(VmDiskPanel, props)
    for (const n of ['Versions of disk 5', 'Lock disk 5', 'Unlock disk 5', 'Grow disk 5']) {
      expect((await screen.findByRole('button', { name: n })).className).toContain('pointer-coarse:min-h-11')
    }
  })

  it('returns focus to the Grow button when the dialog closes', async () => {
    render(VmDiskPanel, props)
    const trigger = await screen.findByRole('button', { name: 'Grow disk 5' })
    trigger.focus()
    await fireEvent.click(trigger)
    await fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('uses a text token with enough contrast for the hint and the description', async () => {
    render(VmDiskPanel, props)
    await fireEvent.click(await screen.findByRole('button', { name: 'Grow disk 5' }))
    const input = await screen.findByLabelText('New size (GiB)')
    const hint = document.getElementById(input.getAttribute('aria-describedby')!.split(' ')[0])!
    expect(hint.className).toContain('text-secondary-foreground')
    expect(hint.className).not.toContain('text-muted-foreground')
  })
})
