import { describe, it, expect } from 'vitest'
import {
  VOLUME_TYPE_OPTIONS, isVmDiskVolume, volumeTypeLabel, volumeTypeVariant,
} from './volume-type'

describe('volume type registry', () => {
  it('offers vm_disk with a readable label', () => {
    expect(VOLUME_TYPE_OPTIONS).toContainEqual({ value: 'vm_disk', label: 'VM disk' })
  })

  it('lists each type value once', () => {
    const values = VOLUME_TYPE_OPTIONS.map((o) => o.value)
    expect(new Set(values).size).toBe(values.length)
  })
})

describe('volumeTypeLabel', () => {
  it('maps every option value to its label', () => {
    for (const o of VOLUME_TYPE_OPTIONS) expect(volumeTypeLabel(o.value)).toBe(o.label)
  })

  it('never shows the raw vm_disk value', () => {
    expect(volumeTypeLabel('vm_disk')).toBe('VM disk')
  })

  it('shows an unknown type unchanged and an empty type as empty', () => {
    expect(volumeTypeLabel('s3-tables')).toBe('s3-tables')
    expect(volumeTypeLabel(undefined)).toBe('')
    expect(volumeTypeLabel('')).toBe('')
  })
})

describe('volumeTypeVariant', () => {
  it('uses primary for lake types', () => {
    expect(volumeTypeVariant('iceberg')).toBe('primary')
    expect(volumeTypeVariant('lance')).toBe('primary')
  })

  it('uses a distinct variant for vm_disk', () => {
    expect(volumeTypeVariant('vm_disk')).toBe('outline')
  })

  it('uses secondary for general, unknown and missing types', () => {
    expect(volumeTypeVariant('general')).toBe('secondary')
    expect(volumeTypeVariant('other')).toBe('secondary')
    expect(volumeTypeVariant(undefined)).toBe('secondary')
  })
})

describe('isVmDiskVolume', () => {
  it('is true only for vm_disk', () => {
    expect(isVmDiskVolume('vm_disk')).toBe(true)
    expect(isVmDiskVolume('general')).toBe(false)
    expect(isVmDiskVolume(undefined)).toBe(false)
  })
})
