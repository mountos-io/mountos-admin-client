import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/svelte'
import VmDiskSessions from './VmDiskSessions.svelte'
import type { VmDiskApi, VmDiskSession } from '#lib/core/api/vmdisk.js'

const session = (over: Partial<VmDiskSession> = {}): VmDiskSession => ({
  id: '11', disk: '5', base: '1', host: 'host-a', epoch: '3', mode: 'durable', state: 'attached',
  readOnly: false, createdAt: 1_000_000, updatedAt: 2_000_000, ...over,
})

const props = (over: Record<string, unknown> = {}) => ({
  api: {} as VmDiskApi, sessions: [session()], loading: false, hasMore: false, canOperate: true,
  onMore: vi.fn(), onChanged: vi.fn(), ...over,
})

describe('VmDiskSessions', () => {
  it('shows state, host and epoch', () => {
    render(VmDiskSessions, props())
    expect(screen.getByText('host-a')).toBeInTheDocument()
    expect(screen.getByText('attached')).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument()
  })

  it('shows detach and discard to an operator only', () => {
    const { unmount } = render(VmDiskSessions, props())
    expect(screen.getByRole('button', { name: /^Detach/ })).toBeEnabled()
    expect(screen.getByRole('button', { name: /^Discard/ })).toBeEnabled()
    unmount()
    render(VmDiskSessions, props({ canOperate: false }))
    expect(screen.queryByRole('button', { name: /^Detach/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Discard/ })).toBeNull()
  })

  it('disables both actions for a discarded session', () => {
    render(VmDiskSessions, props({ sessions: [session({ state: 'discarded' })] }))
    expect(screen.getByRole('button', { name: /^Detach/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: /^Discard/ })).toBeDisabled()
  })

  it('shows the empty state', () => {
    render(VmDiskSessions, props({ sessions: [] }))
    expect(screen.getByText('[ no sessions ]')).toBeInTheDocument()
  })
})
