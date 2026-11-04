import { describe, it, expect, vi } from 'vitest'
import type { RequestFn } from '@mountos-io/admin-sdk'
import { createVmDiskApi, createVmDiskHostApi, query, vmDiskBase } from './vmdisk'

const fake = () => {
  const fn = vi.fn(async () => ({ items: [] }))
  return { fn, req: fn as unknown as RequestFn }
}

describe('vmdisk api', () => {
  it('builds the base path with an encoded fork', () => {
    expect(vmDiskBase(7, 'dev/x')).toBe('/api/v1/volumes/7/forks/dev%2Fx/vmdisk')
  })

  it('skips empty query values', () => {
    expect(query({ a: '', b: undefined, c: 'x y', d: 0 })).toBe('?c=x+y&d=0')
    expect(query({})).toBe('')
  })

  it('lists versions of a disk with a cursor', async () => {
    const { fn, req } = fake()
    await createVmDiskApi(req, 7, 'main').listVersions({ disk: '5', after: 'c1', limit: 50 })
    expect(fn).toHaveBeenCalledWith('GET', '/api/v1/volumes/7/forks/main/vmdisk/versions?disk=5&after=c1&limit=50', undefined, undefined)
  })

  it('reads the summary from the fork route and passes the abort signal', async () => {
    const { fn, req } = fake()
    const ctrl = new AbortController()
    await createVmDiskApi(req, 7, 'dev/x').getSummary(ctrl.signal)
    expect(fn).toHaveBeenCalledWith('GET', '/api/v1/volumes/7/forks/dev%2Fx/vmdisk/summary', undefined, ctrl.signal)
  })

  it('posts clone, ref and session calls to the documented routes', async () => {
    const { fn, req } = fake()
    const api = createVmDiskApi(req, 7, 'main')
    await api.cloneVersion('9', 2)
    await api.createRef('base', '9', true)
    await api.moveRef('base', '9', '10')
    await api.deleteRef('base', '10')
    await api.detachSession('4', '7')
    await api.discardSession('4', '8')
    const b = '/api/v1/volumes/7/forks/main/vmdisk'
    expect(fn.mock.calls).toEqual([
      ['POST', `${b}/versions/9/clone`, { count: 2 }],
      ['POST', `${b}/refs`, { name: 'base', versionId: '9', fixed: true }],
      ['POST', `${b}/refs/move`, { name: 'base', expectVersionId: '9', newVersionId: '10' }],
      ['POST', `${b}/refs/delete`, { name: 'base', expectVersionId: '10' }],
      ['POST', `${b}/sessions/4/detach`, { epoch: '7' }],
      ['POST', `${b}/sessions/4/discard`, { epoch: '8' }],
    ])
  })

  it('calls the volume level host routes', async () => {
    const { fn, req } = fake()
    const api = createVmDiskHostApi(req, 7)
    await api.listHosts()
    await api.enrolHost('node-a')
    await api.enrolHost()
    await api.revokeHost('3')
    const b = '/api/v1/volumes/7/vmdisk/hosts'
    expect(fn.mock.calls).toEqual([
      ['GET', b, undefined, undefined],
      ['POST', b, { name: 'node-a' }],
      ['POST', b, {}],
      ['POST', `${b}/3/revoke`, {}],
    ])
  })
})
