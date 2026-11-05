import type { VmDiskCount, VmDiskSession, VmDiskSummary, VmDiskVersion } from '../api/vmdisk.js'
import type { BadgeVariant } from '#lib/components/ui/badge/index.js'

export interface VersionRow {
  version: VmDiskVersion
  depth: number
}

// Deeper rows keep the cap indent, so a long version chain stays inside the table.
export const MAX_INDENT_DEPTH = 6

export function indentRem(depth: number): number {
  return 0.75 + Math.min(Math.max(depth, 0), MAX_INDENT_DEPTH) * 1.25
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

// The cursor of the next page of a list answer. The server sends "0" on the
// last page, and "0" is a truthy string, so it needs this check.
export function nextCursor(page: { next?: string }): string | undefined {
  return page.next && page.next !== '0' ? page.next : undefined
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

export function countOf(list: VmDiskCount[] | undefined, name: string): number {
  return list?.find((c) => c.name === name)?.count ?? 0
}

export function totalCount(list: VmDiskCount[] | undefined): number {
  return (list ?? []).reduce((n, c) => n + c.count, 0)
}

// A byte counter arrives as a decimal string. Precision above 2^53 is lost,
// which is fine for a display value. A bad value gives 0.
export function bytesOf(s: string | undefined): number {
  const n = Number(s)
  return Number.isFinite(n) && n > 0 ? n : 0
}

// A share from 0 to 1 as a percent. A value outside the range is clamped.
export function formatShare(x: number | undefined): string {
  const v = Math.min(Math.max(Number.isFinite(x) ? (x as number) : 0, 0), 1)
  return `${(v * 100).toFixed(1)}%`
}

// The dedup ratio as "2.50x". 0 means no stored data, shown as a dot.
export function formatRatio(x: number | undefined): string {
  return x && Number.isFinite(x) && x > 0 ? `${x.toFixed(2)}x` : '·'
}

// True when the volume holds no row of any table.
export function summaryIsEmpty(s: VmDiskSummary): boolean {
  return totalCount(s.disks) + totalCount(s.versions) + totalCount(s.chunks) + totalCount(s.packs) + s.sessions.reduce((n, c) => n + c.count, 0) === 0
}
