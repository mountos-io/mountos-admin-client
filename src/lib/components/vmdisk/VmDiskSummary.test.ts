import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/svelte'
import VmDiskSummary from './VmDiskSummary.svelte'
import type { VmDiskApi, VmDiskSummary as Summary } from '#lib/core/api/vmdisk.js'

const summary = (over: Partial<Summary> = {}): Summary => ({
  disks: [{ name: 'root', count: 2 }, { name: 'data', count: 1 }],
  versions: [{ name: 'live', count: 4 }, { name: 'pending', count: 1 }],
  sessions: [{ state: 'attached', mode: 'streamed', count: 2 }, { state: 'attached', mode: 'durable', count: 1 }],
  chunks: [{ name: 'live', count: 9 }], packs: [{ name: 'written', count: 2 }],
  liveLogicalBytes: '8589934592', livePhysicalBytes: '1073741824', packBytes: '4194304', packLiveBytes: '1048576',
  deadBytes: '3145728', deadShare: 0.75, dedupRatio: 8, ...over,
})

const makeApi = (getSummary: () => Promise<Summary>) =>
  ({ getSummary: vi.fn(getSummary) }) as unknown as VmDiskApi & { getSummary: ReturnType<typeof vi.fn> }

describe('VmDiskSummary', () => {
  it('shows counts, bytes, ratio and dead share', async () => {
    render(VmDiskSummary, { api: makeApi(async () => summary()) })
    expect(await screen.findByText('Dedup ratio')).toBeInTheDocument()
    expect(screen.getByText('8.00x')).toBeInTheDocument()
    expect(screen.getByText('75.0%')).toBeInTheDocument()
    expect(screen.getByText('8 GB')).toBeInTheDocument()
    expect(screen.getByText('root 2')).toBeInTheDocument()
    expect(screen.getByText('pending 1')).toBeInTheDocument()
  })

  it('adds the modes of a session state into one count', async () => {
    render(VmDiskSummary, { api: makeApi(async () => summary()) })
    expect(await screen.findByText('attached 3')).toBeInTheDocument()
  })

  it('shows a loading status first', () => {
    render(VmDiskSummary, { api: makeApi(() => new Promise<Summary>(() => {})) })
    expect(screen.getByRole('status', { name: 'Loading summary' })).toBeInTheDocument()
  })

  it('shows the empty state for a volume with no rows', async () => {
    const empty = summary({ disks: [], versions: [], sessions: [], chunks: [], packs: [], dedupRatio: 0 })
    render(VmDiskSummary, { api: makeApi(async () => empty) })
    expect(await screen.findByText('[ no data ]')).toBeInTheDocument()
  })

  it('shows the error and reloads on Retry', async () => {
    const api = makeApi(async () => { throw new Error('boom') })
    render(VmDiskSummary, { api })
    expect(await screen.findByRole('alert')).toHaveTextContent('boom')
    api.getSummary.mockResolvedValueOnce(summary())
    await fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getByText('8.00x')).toBeInTheDocument())
    expect(api.getSummary).toHaveBeenCalledTimes(2)
  })

  it('reads again when reload changes', async () => {
    const api = makeApi(async () => summary())
    const { rerender } = render(VmDiskSummary, { api, reload: 0 })
    await screen.findByText('Dedup ratio')
    await rerender({ api, reload: 1 })
    await waitFor(() => expect(api.getSummary).toHaveBeenCalledTimes(2))
  })
})
