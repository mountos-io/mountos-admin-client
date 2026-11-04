import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/svelte'
import VmDiskPanel from './VmDiskPanel.svelte'

// The panel reads through the shared request function. The answers hold the
// wire shape: ids and sizes are strings and the last page has next "0".
vi.mock('#lib/core/stores/client.svelte.js', () => ({
  request: vi.fn(async (_method: string, path: string) => {
    if (path.endsWith('/disks') || path.includes('/disks?')) {
      return { items: [{ id: '5', generation: '2', size: '1073741824', headVersion: '9', kind: 'root' }], next: '0' }
    }
    if (path.includes('/sessions')) {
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

describe('VmDiskPanel wire shape', () => {
  it('shows the size of a disk and no load more on the last page', async () => {
    render(VmDiskPanel, { volumeId: 7, forkOptions: [{ value: 'main', label: 'main' }], canWrite: false, canOperate: false })
    expect(await screen.findByText('1 GB')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Load more disks/ })).toBeNull()
    expect(screen.getByText('Disks (1)')).toBeInTheDocument()
  })
})
