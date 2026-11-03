import type { VmDiskSession, VmDiskVersion } from '../api/vmdisk.js'
import type { BadgeVariant } from '#lib/components/ui/badge/index.js'

export interface VersionRow {
  version: VmDiskVersion
  depth: number
}

// Orders versions as a tree, parents before children, siblings by creation
// time then id. A version whose parent is absent from the list, or that
// names itself, is a root. A parent cycle never loops: each version shows once.
export function buildVersionRows(versions: VmDiskVersion[]): VersionRow[] {
  const byId = new Map(versions.map((v) => [v.id, v]))
  const children = new Map<string, VmDiskVersion[]>()
  const roots: VmDiskVersion[] = []
  for (const v of versions) {
    if (v.parent !== v.id && byId.has(v.parent)) {
      const list = children.get(v.parent) ?? []
      list.push(v)
      children.set(v.parent, list)
    } else {
      roots.push(v)
    }
  }
  const order = (a: VmDiskVersion, b: VmDiskVersion) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const rows: VersionRow[] = []
  const seen = new Set<string>()
  const walk = (v: VmDiskVersion, depth: number) => {
    if (seen.has(v.id)) return
    seen.add(v.id)
    rows.push({ version: v, depth })
    for (const c of (children.get(v.id) ?? []).sort(order)) walk(c, depth + 1)
  }
  for (const r of roots.sort(order)) walk(r, 0)
  // Versions inside a parent cycle have no root. Show them flat.
  for (const v of [...versions].sort(order)) walk(v, 0)
  return rows
}

const VERSION_STATE: Record<string, BadgeVariant> = {
  live: 'success',
  pending: 'warning',
  deleting: 'warning',
  dead: 'outline',
}

export function versionStateVariant(state: string): BadgeVariant {
  return VERSION_STATE[state] ?? 'outline'
}

const SESSION_STATE: Record<string, BadgeVariant> = {
  attached: 'success',
  detached: 'warning',
  discarded: 'outline',
}

export function sessionStateVariant(state: string): BadgeVariant {
  return SESSION_STATE[state] ?? 'outline'
}

// The attached session of each disk, keyed by disk id. A disk has at most one.
export function liveSessionByDisk(sessions: VmDiskSession[]): Map<string, VmDiskSession> {
  const m = new Map<string, VmDiskSession>()
  for (const s of sessions) if (s.state === 'attached') m.set(s.disk, s)
  return m
}

// Detach needs an attached session. Discard also accepts a detached one.
export function canDetach(s: VmDiskSession): boolean {
  return s.state === 'attached'
}

export function canDiscard(s: VmDiskSession): boolean {
  return s.state === 'attached' || s.state === 'detached'
}

// Unix microseconds to a Date. A zero or missing time gives null.
export function microsToDate(us: number | undefined): Date | null {
  return us ? new Date(Math.floor(us / 1000)) : null
}

// Summary text for a clone result. Each item holds a disk or an error.
export function cloneSummary(items: { disk?: unknown; error?: string }[]): { ok: number; failed: number; firstError?: string } {
  let ok = 0
  let failed = 0
  let firstError: string | undefined
  for (const i of items) {
    if (i.error) { failed++; firstError ??= i.error } else ok++
  }
  return { ok, failed, firstError }
}
