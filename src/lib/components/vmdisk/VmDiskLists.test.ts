import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte'
import VmDiskVersions from './VmDiskVersions.svelte'
import VmDiskRefs from './VmDiskRefs.svelte'
import type { VmDiskApi, VmDiskPage, VmDiskRef, VmDiskVersion } from '#lib/core/api/vmdisk.js'

// The server sends ids and byte counters as decimal strings and "0" as the
// cursor of the last page.
const version = (over: Partial<VmDiskVersion> = {}): VmDiskVersion => ({
  id: '2', parent: '1', disk: '5', size: '1073741824', logicalBytes: '2097152', physicalBytes: '4096',
  createdAt: 1_000_000, pins: 0, state: 'live', flattened: false, delta: false, ...over,
})

const ref = (over: Partial<VmDiskRef> = {}): VmDiskRef => ({
  name: 'base', id: '3', version: '2', fixed: false, createdAt: 1_000_000, creatorFork: 0, ...over,
})

const page = <T,>(items: T[], next: string): VmDiskPage<T> => ({ items, next })

describe('VmDiskVersions wire shape', () => {
  it('formats the byte strings of a version', async () => {
    const api = { listVersions: vi.fn(async () => page([version()], '0')) } as unknown as VmDiskApi
    render(VmDiskVersions, { api, diskId: '5', canWrite: false, onCloned: vi.fn() })
    expect(await screen.findByText('1 GB')).toBeInTheDocument()
    expect(screen.getByText('2 MB')).toBeInTheDocument()
    expect(screen.getByText('4 KB')).toBeInTheDocument()
  })

  it('offers no more versions on the last page', async () => {
    const api = { listVersions: vi.fn(async () => page([version()], '0')) } as unknown as VmDiskApi
    render(VmDiskVersions, { api, diskId: '5', canWrite: false, onCloned: vi.fn() })
    await screen.findByText('1 GB')
    expect(screen.queryByRole('button', { name: /Load more versions/ })).toBeNull()
  })

  it('loads the next page with its cursor and ends at "0"', async () => {
    const listVersions = vi.fn()
      .mockResolvedValueOnce(page([version({ id: '2' })], '2'))
      .mockResolvedValueOnce(page([version({ id: '3', parent: '2' })], '0'))
    render(VmDiskVersions, { api: { listVersions } as unknown as VmDiskApi, diskId: '5', canWrite: false, onCloned: vi.fn() })
    await fireEvent.click(await screen.findByRole('button', { name: /Load more versions/ }))
    await waitFor(() => expect(listVersions).toHaveBeenCalledTimes(2))
    expect(listVersions.mock.calls[1][0]).toEqual({ disk: '5', limit: 200, after: '2' })
    await waitFor(() => expect(screen.queryByRole('button', { name: /Load more versions/ })).toBeNull())
  })
})

describe('VmDiskRefs wire shape', () => {
  it('offers no more refs on the last page', async () => {
    const api = { listRefs: vi.fn(async () => page([ref()], '0')) } as unknown as VmDiskApi
    render(VmDiskRefs, { api, canWrite: false })
    await screen.findByText('base')
    expect(screen.queryByRole('button', { name: /Load more/ })).toBeNull()
  })

  it('loads the next page with its cursor', async () => {
    const listRefs = vi.fn()
      .mockResolvedValueOnce(page([ref({ name: 'a' })], '7'))
      .mockResolvedValueOnce(page([ref({ name: 'b', id: '8' })], '0'))
    render(VmDiskRefs, { api: { listRefs } as unknown as VmDiskApi, canWrite: false })
    await fireEvent.click(await screen.findByRole('button', { name: /Load more/ }))
    await waitFor(() => expect(listRefs).toHaveBeenCalledTimes(2))
    expect(listRefs.mock.calls[1][0]).toEqual({ limit: 200, after: '7' })
    await waitFor(() => expect(screen.queryByRole('button', { name: /Load more/ })).toBeNull())
  })
})
