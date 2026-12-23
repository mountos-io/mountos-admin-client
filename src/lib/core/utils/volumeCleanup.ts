export interface CleanupChoice {
  meta: boolean
  storage: boolean
  vault: boolean
}

export interface CleanupVolume {
  graceDays: number
  encryption: boolean
  volumeType?: string
}

/**
 * The kinds of data that a cleanup deletes under a choice. Stored data can be
 * found only through the metadata, so it goes only together with it. A VM disk
 * volume deletes both or none.
 */
export function effectiveCleanup(choice: CleanupChoice, volumeType?: string): CleanupChoice {
  const storage = choice.meta && choice.storage
  return { meta: volumeType === 'vm_disk' ? storage : choice.meta, storage, vault: choice.vault }
}

/** Says until when the volume can be activated and what stays unreadable. */
export function cleanupNotes(choice: CleanupChoice, volume: CleanupVolume): string[] {
  const on = effectiveCleanup(choice, volume.volumeType)
  if (!on.meta && !on.storage && !on.vault) {
    return ['All data and keys stay. You can activate this volume at any time.']
  }
  const days = volume.graceDays
  const notes = [
    days > 0
      ? `You can activate this volume for ${days} ${days === 1 ? 'day' : 'days'}. After that the cleanup starts, and the volume cannot be activated.`
      : 'The cleanup can start immediately. After it starts, the volume cannot be activated.'
  ]
  if (on.meta && !on.storage) {
    notes.push('The stored data stays, but its metadata is deleted. mountOS can never read this data again.')
  }
  if (on.vault) {
    notes.push('The API keys and shared links of this volume are deleted.')
    if (volume.encryption && !on.storage) {
      notes.push('The stored data stays, but its encryption key is deleted. This data can never be read again.')
    }
  }
  return notes
}
