import type { VMDiskTuning, VMDiskTuningInput } from '#lib/core/api/types.js'

// The VM disk tuning settings of a storage as form fields. An empty field is null.
export type TuningValues = {
  ioTimeoutS: number | null
  probeWidth: number | null
  readAheadBlocks: number | null
  readAheadMib: number | null
}

type TuningKey = keyof TuningValues

// The single table for the tuning fields. The defaults and ranges must match the server.
// A cleared field on edit sends its default.
export const TUNING_FIELDS: readonly {
  key: TuningKey
  label: string
  default: number
  min: number
  max: number
  help: string
}[] = [
  { key: 'ioTimeoutS', label: 'I/O timeout (seconds)', default: 30, min: 1, max: 600, help: 'How long one object request may take. Raise it for a distant or slow storage.' },
  { key: 'probeWidth', label: 'Parallel requests', default: 32, min: 1, max: 128, help: 'Blocks that one recovery batch fetches at the same time.' },
  { key: 'readAheadBlocks', label: 'Read-ahead (blocks)', default: 96, min: 0, max: 1024, help: 'Blocks fetched ahead of a read. Zero turns read-ahead off.' },
  { key: 'readAheadMib', label: 'Read-ahead memory (MiB)', default: 128, min: 1, max: 2048, help: 'Host memory that read-ahead may hold for one volume.' },
]

// The server returns the settings in force, defaults included, so a form field shows the
// stored value.
export function tuningOf(t: VMDiskTuning): TuningValues {
  return {
    ioTimeoutS: t.ioTimeoutS,
    probeWidth: t.probeWidth,
    readAheadBlocks: t.readAheadBlocks,
    readAheadMib: t.readAheadMib,
  }
}

// tuningInput returns the fields that the request must send, or undefined when none. A field
// that is set and differs from `current` is sent. An empty field on edit sends the default, so
// clearing a field resets it. With no `current` (create) every set field is sent.
export function tuningInput(v: TuningValues, current?: VMDiskTuning): VMDiskTuningInput | undefined {
  const out: VMDiskTuningInput = {}
  for (const f of TUNING_FIELDS) {
    const raw = v[f.key]
    const empty = raw === null || raw === undefined || Number.isNaN(raw)
    if (empty && !current) continue
    const n = empty ? f.default : raw
    if (current && current[f.key] === n) continue
    out[f.key] = n
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function tuningSummary(t: VMDiskTuning): string {
  return `${t.ioTimeoutS} s timeout, ${t.probeWidth} parallel, read-ahead ${t.readAheadBlocks} blocks / ${t.readAheadMib} MiB`
}
