import { describe, it, expect } from 'vitest'
import type { VMDiskTuning } from '../api/types'
import { TUNING_FIELDS, tuningInput, tuningOf, tuningSummary, type TuningValues } from './vmdisk-tuning'

const empty: TuningValues = { ioTimeoutS: null, probeWidth: null, readAheadBlocks: null, readAheadMib: null }
const current: VMDiskTuning = { ioTimeoutS: 30, probeWidth: 32, readAheadBlocks: 96, readAheadMib: 128 }

describe('tuningInput', () => {
  it('sends nothing on create when every field is empty', () => {
    expect(tuningInput(empty)).toBeUndefined()
  })

  it('sends only the set fields on create', () => {
    expect(tuningInput({ ...empty, probeWidth: 8 })).toEqual({ probeWidth: 8 })
  })

  it('sends nothing on edit when no field changed', () => {
    expect(tuningInput(tuningOf(current), current)).toBeUndefined()
  })

  it('sends only the changed field on edit', () => {
    expect(tuningInput({ ...tuningOf(current), ioTimeoutS: 60 }, current)).toEqual({ ioTimeoutS: 60 })
  })

  it('sends the default for a cleared field on edit', () => {
    const stored = { ...current, ioTimeoutS: 90 }
    expect(tuningInput({ ...tuningOf(stored), ioTimeoutS: null }, stored)).toEqual({ ioTimeoutS: 30 })
  })

  it('sends nothing for a cleared field that is already the default', () => {
    expect(tuningInput({ ...tuningOf(current), ioTimeoutS: null }, current)).toBeUndefined()
  })

  it('keeps zero read-ahead blocks', () => {
    expect(tuningInput({ ...empty, readAheadBlocks: 0 })).toEqual({ readAheadBlocks: 0 })
    expect(tuningInput({ ...tuningOf(current), readAheadBlocks: 0 }, current)).toEqual({ readAheadBlocks: 0 })
  })

  it('treats NaN as empty', () => {
    expect(tuningInput({ ...empty, probeWidth: Number.NaN })).toBeUndefined()
    expect(tuningInput({ ...tuningOf(current), probeWidth: Number.NaN }, current)).toBeUndefined()
  })
})

describe('TUNING_FIELDS', () => {
  it('keeps every default inside its range', () => {
    for (const f of TUNING_FIELDS) {
      expect(f.default).toBeGreaterThanOrEqual(f.min)
      expect(f.default).toBeLessThanOrEqual(f.max)
    }
  })
})

describe('tuningSummary', () => {
  it('lists the four settings', () => {
    expect(tuningSummary(current)).toBe('30 s timeout, 32 parallel, read-ahead 96 blocks / 128 MiB')
  })
})
