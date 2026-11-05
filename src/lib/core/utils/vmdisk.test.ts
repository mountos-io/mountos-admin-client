import { describe, it, expect } from 'vitest'
import type { VmDiskSession, VmDiskSummary, VmDiskVersion } from '../api/vmdisk'
import {
  buildVersionRows, bytesOf, canDetach, canDiscard, cloneSummary, indentRem, liveSessionByDisk, MAX_INDENT_DEPTH,
  countOf, formatRatio, formatShare, microsToDate, nextCursor, sessionStateVariant, summaryIsEmpty, totalCount, versionStateVariant,
} from './vmdisk'

const ver = (id: string, parent: string, over: Partial<VmDiskVersion> = {}): VmDiskVersion => ({
  id, parent, disk: '1', size: '1', logicalBytes: '1', physicalBytes: '1', createdAt: Number(id), pins: 0,
  state: 'live', flattened: false, delta: false, ...over,
})
const sess = (id: string, disk: string, state: string): VmDiskSession => ({
  id, disk, base: '1', host: 'h', epoch: '1', mode: 'durable', state, readOnly: false, createdAt: 1, updatedAt: 1,
})

describe('buildVersionRows', () => {
  it('orders parents before children with depth', () => {
    const rows = buildVersionRows([ver('3', '2'), ver('2', '1'), ver('1', '0'), ver('4', '1')])
    expect(rows.map((r) => [r.version.id, r.depth])).toEqual([['1', 0], ['2', 1], ['3', 2], ['4', 1]])
  })

  it('makes a version with a missing or self parent a root', () => {
    const rows = buildVersionRows([ver('5', '9'), ver('6', '6')])
    expect(rows.map((r) => r.depth)).toEqual([0, 0])
  })

  it('shows each version once when parents form a cycle', () => {
    const rows = buildVersionRows([ver('1', '2'), ver('2', '1')])
    expect(rows.map((r) => r.version.id).sort()).toEqual(['1', '2'])
  })

  it('returns no rows for no versions', () => {
    expect(buildVersionRows([])).toEqual([])
  })
})

describe('indentRem', () => {
  it('indents each level and stops at the cap', () => {
    expect(indentRem(0)).toBe(0.75)
    expect(indentRem(1)).toBe(2)
    expect(indentRem(MAX_INDENT_DEPTH)).toBe(0.75 + MAX_INDENT_DEPTH * 1.25)
    expect(indentRem(MAX_INDENT_DEPTH + 50)).toBe(indentRem(MAX_INDENT_DEPTH))
  })
})

describe('session helpers', () => {
  it('keeps only attached sessions as live', () => {
    const m = liveSessionByDisk([sess('a', '1', 'attached'), sess('b', '2', 'detached'), sess('c', '3', 'discarded')])
    expect([...m.keys()]).toEqual(['1'])
  })

  it('allows detach only when attached and discard when attached or detached', () => {
    expect([canDetach(sess('a', '1', 'attached')), canDetach(sess('a', '1', 'detached'))]).toEqual([true, false])
    expect(['attached', 'detached', 'discarded'].map((s) => canDiscard(sess('a', '1', s)))).toEqual([true, true, false])
  })

  it('maps states to badge variants and falls back to outline', () => {
    expect(versionStateVariant('live')).toBe('success')
    expect(versionStateVariant('new-state')).toBe('outline')
    expect(sessionStateVariant('attached')).toBe('success')
    expect(sessionStateVariant('x')).toBe('outline')
  })
})

describe('nextCursor', () => {
  it('ends the list at the "0" of the last page and at an absent or empty cursor', () => {
    expect(nextCursor({ next: '0' })).toBeUndefined()
    expect(nextCursor({ next: '' })).toBeUndefined()
    expect(nextCursor({})).toBeUndefined()
  })

  it('keeps a cursor that names a row', () => {
    expect(nextCursor({ next: '42' })).toBe('42')
    expect(nextCursor({ next: '10' })).toBe('10')
  })
})

describe('microsToDate', () => {
  it('converts microseconds and treats zero as absent', () => {
    expect(microsToDate(1_500_000)?.getTime()).toBe(1500)
    expect(microsToDate(0)).toBeNull()
    expect(microsToDate(undefined)).toBeNull()
  })
})

describe('cloneSummary', () => {
  it('counts clones and keeps the first error', () => {
    expect(cloneSummary([{ disk: {} }, { error: 'quota' }, { error: 'busy' }])).toEqual({ ok: 1, failed: 2, firstError: 'quota' })
  })
})

const emptySummary = (): VmDiskSummary => ({
  disks: [], versions: [], sessions: [], chunks: [], packs: [], liveLogicalBytes: '0', livePhysicalBytes: '0',
  packBytes: '0', packLiveBytes: '0', deadBytes: '0', deadShare: 0, dedupRatio: 0,
})

describe('summary helpers', () => {
  it('counts a name and a total, and reads an absent list as zero', () => {
    const list = [{ name: 'live', count: 3 }, { name: 'dead', count: 2 }]
    expect([countOf(list, 'live'), countOf(list, 'pending'), countOf(undefined, 'live')]).toEqual([3, 0, 0])
    expect([totalCount(list), totalCount([]), totalCount(undefined)]).toEqual([5, 0, 0])
  })

  it('parses a byte counter and gives 0 for a bad or negative value', () => {
    expect([bytesOf('2048'), bytesOf(''), bytesOf('x'), bytesOf('-5'), bytesOf(undefined)]).toEqual([2048, 0, 0, 0, 0])
  })

  it('formats a share as a clamped percent', () => {
    expect([formatShare(0.756), formatShare(0), formatShare(2), formatShare(-1), formatShare(NaN), formatShare(undefined)])
      .toEqual(['75.6%', '0.0%', '100.0%', '0.0%', '0.0%', '0.0%'])
  })

  it('formats a ratio and shows a dot for no data', () => {
    expect([formatRatio(2.5), formatRatio(0), formatRatio(undefined), formatRatio(Infinity)]).toEqual(['2.50x', '·', '·', '·'])
  })

  it('knows an empty summary from one with any row', () => {
    expect(summaryIsEmpty(emptySummary())).toBe(true)
    expect(summaryIsEmpty({ ...emptySummary(), packs: [{ name: 'dead', count: 1 }] })).toBe(false)
    expect(summaryIsEmpty({ ...emptySummary(), sessions: [{ state: 'attached', mode: 'streamed', count: 1 }] })).toBe(false)
  })
})
