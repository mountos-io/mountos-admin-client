import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/svelte'
import VmDiskHosts from './VmDiskHosts.svelte'
import type { VmDiskHost, VmDiskHostApi } from '#lib/core/api/vmdisk.js'

const copyText = vi.hoisted(() => vi.fn(async () => true))
vi.mock('#lib/core/utils/clipboard.js', () => ({ copyText }))

const live: VmDiskHost = { hostId: '1', name: 'node-a', apiKey: 'KEY1', createdAt: '2026-11-04T00:00:00Z' }
const dead: VmDiskHost = { hostId: '2', name: 'node-b', apiKey: 'KEY2', createdAt: '2026-11-04T00:00:00Z', revokedAt: '2026-11-05T00:00:00Z' }

const makeApi = (over: Partial<VmDiskHostApi> = {}) => ({
  listHosts: vi.fn(async () => ({ hosts: [live, dead] })),
  enrolHost: vi.fn(async () => ({ hostId: '3', apiKey: 'KEY3', apiSecret: 'SECRET3' })),
  revokeHost: vi.fn(async () => ({})),
  ...over,
}) as unknown as VmDiskHostApi & { listHosts: ReturnType<typeof vi.fn>, enrolHost: ReturnType<typeof vi.fn>, revokeHost: ReturnType<typeof vi.fn> }

describe('VmDiskHosts', () => {
  beforeEach(() => copyText.mockClear())

  it('lists hosts with their state', async () => {
    render(VmDiskHosts, { api: makeApi(), canOperate: true })
    expect(await screen.findByText('node-a')).toBeInTheDocument()
    expect(screen.getByText('Live')).toBeInTheDocument()
    expect(screen.getByText('Revoked')).toBeInTheDocument()
  })

  it('shows no enrol or revoke control to a caller that cannot operate', async () => {
    render(VmDiskHosts, { api: makeApi(), canOperate: false })
    await screen.findByText('node-a')
    expect(screen.queryByRole('button', { name: 'Enrol host' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Revoke host/ })).toBeNull()
  })

  it('disables revoke for a revoked host', async () => {
    render(VmDiskHosts, { api: makeApi(), canOperate: true })
    await screen.findByText('node-a')
    expect(screen.getByRole('button', { name: 'Revoke host 1' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Revoke host 2' })).toBeDisabled()
  })

  it('shows the key pair once after an enrol and clears it on Done', async () => {
    const api = makeApi()
    render(VmDiskHosts, { api, canOperate: true })
    await screen.findByText('node-a')
    await fireEvent.click(screen.getByRole('button', { name: 'Enrol host' }))
    await fireEvent.input(screen.getByLabelText(/Name/), { target: { value: 'node-c' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Enrol' }))
    expect(api.enrolHost).toHaveBeenCalledWith('node-c')
    expect(await screen.findByText('SECRET3')).toBeInTheDocument()
    expect(screen.getByText(/not shown again/)).toBeInTheDocument()
    await fireEvent.click(screen.getByRole('button', { name: 'Copy api secret' }))
    expect(copyText).toHaveBeenCalledWith('SECRET3')
    expect(await screen.findByText('Copied')).toBeInTheDocument()
    await fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByText('SECRET3')).toBeNull())
  })

  it('revokes only after the confirmation', async () => {
    const api = makeApi()
    render(VmDiskHosts, { api, canOperate: true })
    await screen.findByText('node-a')
    await fireEvent.click(screen.getByRole('button', { name: 'Revoke host 1' }))
    expect(api.revokeHost).not.toHaveBeenCalled()
    await fireEvent.click(screen.getByRole('button', { name: 'Revoke' }))
    await waitFor(() => expect(api.revokeHost).toHaveBeenCalledWith('1'))
  })

  it('shows the error with a retry', async () => {
    const api = makeApi({ listHosts: vi.fn(async () => { throw new Error('boom') }) })
    render(VmDiskHosts, { api, canOperate: true })
    expect(await screen.findByText('boom')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })
})
