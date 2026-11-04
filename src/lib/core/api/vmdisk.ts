import type { RequestFn } from '@mountos-io/admin-sdk'

// The vm_disk admin routes are not part of the typed SDK yet, so this module
// keeps their wire types and calls them through the shared request pipeline.
// Ids are decimal strings. Times are unix microseconds. Sizes are bytes.

export type VmDiskKind = 'root' | 'data' | 'memory'
export type VmDiskVersionState = 'live' | 'deleting' | 'dead' | 'pending'
export type VmDiskSessionState = 'attached' | 'detached' | 'discarded'

export interface VmDiskPage<T> {
  items: T[]
  next?: string
}

export interface VmDisk {
  id: string
  generation: number
  size: number
  headVersion: string
  kind: VmDiskKind | string
}

export interface VmDiskVersion {
  id: string
  parent: string
  disk: string
  size: number
  logicalBytes: number
  physicalBytes: number
  createdAt: number
  pins: number
  state: VmDiskVersionState | string
  flattened: boolean
  delta: boolean
}

export interface VmDiskRef {
  name: string
  id: string
  version: string
  fixed: boolean
  createdAt: number
  creatorFork: string
}

export interface VmDiskSession {
  id: string
  disk: string
  base: string
  host: string
  epoch: number
  mode: string
  state: VmDiskSessionState | string
  readOnly: boolean
  createdAt: number
  updatedAt: number
}

export interface VmDiskCloneItem {
  disk?: VmDisk
  session?: VmDiskSession
  error?: string
}

// A host belongs to the volume, not to a fork. apiKey is the key id. The
// secret shows in the enrol answer only. Times are RFC 3339. revokedAt is
// absent for a live host.
export interface VmDiskHost {
  hostId: string
  name: string
  apiKey: string
  createdAt: string
  revokedAt?: string
}

export interface VmDiskHostCredentials {
  hostId: string
  apiKey: string
  apiSecret: string
}

// A count of rows in one state (or of one disk kind). A list holds only the
// names with a count above 0.
export interface VmDiskCount {
  name: string
  count: number
}

export interface VmDiskSessionCount {
  state: string
  mode: string
  count: number
}

// The size of the whole volume over every fork. Byte values are decimal
// strings of stored counters. deadShare is 0 to 1. dedupRatio is the logical
// bytes of the live versions over the live bytes of the packs, 0 for no data.
export interface VmDiskSummary {
  disks: VmDiskCount[]
  versions: VmDiskCount[]
  sessions: VmDiskSessionCount[]
  chunks: VmDiskCount[]
  packs: VmDiskCount[]
  liveLogicalBytes: string
  livePhysicalBytes: string
  packBytes: string
  packLiveBytes: string
  deadBytes: string
  deadShare: number
  dedupRatio: number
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
    createRef: (name: string, versionId: string, fixed: boolean) =>
      post<VmDiskRef>('/refs', { name, versionId, fixed }),
    moveRef: (name: string, expectVersionId: string, newVersionId: string) =>
      post<VmDiskRef>('/refs/move', { name, expectVersionId, newVersionId }),
    deleteRef: (name: string, expectVersionId?: string) =>
      post<Record<string, never>>('/refs/delete', { name, expectVersionId }),
    listSessions: (q: SessionQuery = {}, signal?: AbortSignal) =>
      get<VmDiskPage<VmDiskSession>>(`/sessions${query({ ...q })}`, signal),
    detachSession: (sessionId: string) => post<VmDiskSession>(`/sessions/${seg(sessionId)}/detach`, {}),
    discardSession: (sessionId: string) => post<VmDiskSession>(`/sessions/${seg(sessionId)}/discard`, {}),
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
