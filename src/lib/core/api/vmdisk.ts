import type {
  RequestFn,
  VmDisk,
  VmDiskClone,
  VmDiskCount,
  VmDiskHost,
  VmDiskHostKey,
  VmDiskRef,
  VmDiskSession,
  VmDiskSessionCount,
  VmDiskSummary,
  VmDiskVersion,
} from '@mountos-io/admin-sdk'

// The wire types come from the SDK. Ids and byte counters are decimal strings,
// so a size goes through bytesOf before formatBytes. Times of a disk row are
// unix microseconds. A host belongs to the volume, not to a fork, and its
// secret shows in the enrol answer only.
export type { VmDisk, VmDiskCount, VmDiskHost, VmDiskRef, VmDiskSession, VmDiskSessionCount, VmDiskSummary, VmDiskVersion }
export type VmDiskCloneItem = VmDiskClone
export type VmDiskHostCredentials = VmDiskHostKey

// The answer of a grow: the disk id and its new size in bytes.
export interface VmDiskGrown {
  diskId: string
  size: string
}

export type VmDiskKind = 'root' | 'data' | 'memory'
export type VmDiskVersionState = 'live' | 'deleting' | 'dead' | 'pending'
export type VmDiskSessionState = 'attached' | 'detached' | 'discarded'

// A list answer. next is "0" on the last page, see nextCursor.
export interface VmDiskPage<T> {
  items: T[]
  next?: string
}

export interface PageQuery {
  after?: string
  limit?: number
}

export interface VersionQuery extends PageQuery {
  disk?: string
  parent?: string
  state?: string
}

export interface SessionQuery extends PageQuery {
  state?: string
  host?: string
  disk?: string
}

export function query(params: Record<string, string | number | undefined>): string {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') q.set(k, String(v))
  }
  const s = q.toString()
  return s ? `?${s}` : ''
}

export function vmDiskBase(volumeId: number | string, fork: string): string {
  return `/api/v1/volumes/${volumeId}/forks/${encodeURIComponent(fork)}/vmdisk`
}

export function createVmDiskApi(request: RequestFn, volumeId: number | string, fork: string) {
  const base = vmDiskBase(volumeId, fork)
  const get = <T>(path: string, signal?: AbortSignal) => request<T>('GET', `${base}${path}`, undefined, signal)
  const post = <T>(path: string, body: unknown) => request<T>('POST', `${base}${path}`, body)
  const seg = encodeURIComponent
  return {
    getSummary: (signal?: AbortSignal) => get<VmDiskSummary>('/summary', signal),
    listDisks: (q: PageQuery & { kind?: string } = {}, signal?: AbortSignal) =>
      get<VmDiskPage<VmDisk>>(`/disks${query({ ...q })}`, signal),
    listVersions: (q: VersionQuery = {}, signal?: AbortSignal) =>
      get<VmDiskPage<VmDiskVersion>>(`/versions${query({ ...q })}`, signal),
    cloneVersion: (versionId: string, count: number) =>
      post<VmDiskPage<VmDiskCloneItem>>(`/versions/${seg(versionId)}/clone`, { count }),
    listRefs: (q: PageQuery & { prefix?: string; version?: string } = {}, signal?: AbortSignal) =>
      get<VmDiskPage<VmDiskRef>>(`/refs${query({ ...q })}`, signal),
    // size is the logical size in bytes as a decimal string. kind is root or data.
    // name is 1 to 64 bytes and unique in the volume. The server generates one when it is omitted.
    createDisk: (size: string, kind: 'root' | 'data', name?: string) =>
      post<VmDisk>('/disks', name ? { size, kind, name } : { size, kind }),
    // force skips the recent-use check. A locked disk is refused either way.
    deleteDisk: (id: string, force: boolean) => post<unknown>(`/disks/${seg(id)}/delete`, force ? { force } : {}),
    lockDisk: (id: string) => post<unknown>(`/disks/${seg(id)}/lock`, {}),
    unlockDisk: (id: string) => post<unknown>(`/disks/${seg(id)}/unlock`, {}),
    // newSize is the new logical size in bytes as a decimal string. It must exceed the current size.
    // The server refuses with 409 while a session is attached to the disk.
    growDisk: (id: string, newSize: string) => post<VmDiskGrown>(`/disks/${seg(id)}/grow`, { newSize }),
    createRef: (name: string, versionId: string, fixed: boolean) =>
      post<VmDiskRef>('/refs', { name, versionId, fixed }),
    moveRef: (name: string, expectVersionId: string, newVersionId: string) =>
      post<VmDiskRef>('/refs/move', { name, expectVersionId, newVersionId }),
    deleteRef: (name: string, expectVersionId?: string) =>
      post<Record<string, never>>('/refs/delete', { name, expectVersionId }),
    listSessions: (q: SessionQuery = {}, signal?: AbortSignal) =>
      get<VmDiskPage<VmDiskSession>>(`/sessions${query({ ...q })}`, signal),
    // epoch is the session epoch the operator saw. The server refuses with 409 when the session moved on.
    detachSession: (sessionId: string, epoch: string) => post<VmDiskSession>(`/sessions/${seg(sessionId)}/detach`, { epoch }),
    discardSession: (sessionId: string, epoch: string) => post<VmDiskSession>(`/sessions/${seg(sessionId)}/discard`, { epoch }),
  }
}

export function vmDiskHostsBase(volumeId: number | string): string {
  return `/api/v1/volumes/${volumeId}/vmdisk/hosts`
}

export function createVmDiskHostApi(request: RequestFn, volumeId: number | string) {
  const base = vmDiskHostsBase(volumeId)
  return {
    listHosts: (signal?: AbortSignal) => request<{ hosts: VmDiskHost[] }>('GET', base, undefined, signal),
    enrolHost: (name?: string) => request<VmDiskHostCredentials>('POST', base, name ? { name } : {}),
    revokeHost: (hostId: string) => request<Record<string, never>>('POST', `${base}/${encodeURIComponent(hostId)}/revoke`, {}),
  }
}

export type VmDiskApi = ReturnType<typeof createVmDiskApi>
export type VmDiskHostApi = ReturnType<typeof createVmDiskHostApi>
