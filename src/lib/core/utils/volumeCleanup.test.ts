import { describe, expect, it } from 'vitest'
import { cleanupNotes, effectiveCleanup } from './volumeCleanup.js'

const volume = { graceDays: 14, encryption: true, volumeType: 'general' }

describe('effectiveCleanup', () => {
  it('keeps the stored data when the metadata stays', () => {
    expect(effectiveCleanup({ meta: false, storage: true, vault: true })).toEqual({ meta: false, storage: false, vault: true })
  })

  it('keeps both kinds of a VM disk volume when one stays', () => {
    expect(effectiveCleanup({ meta: true, storage: false, vault: false }, 'vm_disk')).toEqual({ meta: false, storage: false, vault: false })
  })
})

describe('cleanupNotes', () => {
  it('says that a volume that keeps all can be activated at any time', () => {
    const notes = cleanupNotes({ meta: false, storage: true, vault: false }, volume)
    expect(notes).toEqual(['All data and keys stay. You can activate this volume at any time.'])
  })

  it('names the grace period', () => {
    expect(cleanupNotes({ meta: true, storage: true, vault: false }, volume)).toEqual([
      'You can activate this volume for 14 days. After that the cleanup starts, and the volume cannot be activated.'
    ])
    expect(cleanupNotes({ meta: true, storage: true, vault: false }, { ...volume, graceDays: 0 })[0]).toContain('immediately')
  })

  it('warns about kept data without its metadata or its key', () => {
    expect(cleanupNotes({ meta: true, storage: false, vault: false }, volume).join(' ')).toContain('its metadata is deleted. mountOS can never read this data again')
    expect(cleanupNotes({ meta: false, storage: false, vault: true }, volume).join(' ')).toContain('its encryption key is deleted. This data can never be read again')
    expect(cleanupNotes({ meta: false, storage: false, vault: true }, { ...volume, encryption: false }).join(' ')).not.toContain('encryption key')
  })
})
