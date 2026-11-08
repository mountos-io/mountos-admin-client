import type { VMDiskTuning, VMDiskTuningInput } from '#lib/core/api/types.js'

// The VM disk tuning settings of a storage as form fields. An empty field is null.
export type TuningValues = {
  ioTimeoutS: number | null
  probeWidth: number | null
  readAheadBlocks: number | null
  readAheadMib: number | null
}

const KEYS = ['ioTimeoutS', 'probeWidth', 'readAheadBlocks', 'readAheadMib'] as const

// The server returns the settings in force, defaults included, so a form field shows the
// stored value. The server's defaults are 30, 32, 96 and 128.
export function tuningOf(t: VMDiskTuning | undefined): TuningValues {
  return {
    ioTimeoutS: t?.ioTimeoutS ?? null,
    probeWidth: t?.probeWidth ?? null,
    readAheadBlocks: t?.readAheadBlocks ?? null,
    readAheadMib: t?.readAheadMib ?? null,
  }
}

const DEFAULTS: Record<(typeof KEYS)[number], number> = {
  ioTimeoutS: 30,
  probeWidth: 32,
  readAheadBlocks: 96,
  readAheadMib: 128,
}

// tuningInput returns the fields that the request must send, or undefined when none. A field
// that is set and differs from `current` is sent. An empty field on edit sends the default, so
// clearing a field resets it. With no `current` (create) every set field is sent.
export function tuningInput(v: TuningValues, current?: VMDiskTuning): VMDiskTuningInput | undefined {
  const out: VMDiskTuningInput = {}
  for (const k of KEYS) {
    const raw = v[k]
    const empty = raw === null || raw === undefined || Number.isNaN(raw)
    if (empty && !current) continue
    const n = empty ? DEFAULTS[k] : raw
    if (current && current[k] === n) continue
    out[k] = n
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function tuningSummary(t: VMDiskTuning | undefined): string {
  if (!t) return 'Default'
  return `${t.ioTimeoutS} s timeout, ${t.probeWidth} parallel, read-ahead ${t.readAheadBlocks} blocks / ${t.readAheadMib} MiB`
}
