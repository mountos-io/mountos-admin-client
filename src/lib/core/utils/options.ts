export const POLL_OPTIONS = [
  { value: '', label: 'Poll Off' },
  { value: '5', label: '5s' },
  { value: '10', label: '10s' },
  { value: '15', label: '15s' },
  { value: '30', label: '30s' },
  { value: '60', label: '60s' },
] as const

export const SESSION_POLL_OPTIONS = [
  { value: '', label: 'Off' },
  { value: '60', label: '1m' },
  { value: '120', label: '2m' },
  { value: '300', label: '5m' },
] as const

export const BLOCK_SIZES: { value: string; label: string }[] = [
  { value: '65536', label: '64 KiB' },
  { value: '131072', label: '128 KiB' },
  { value: '262144', label: '256 KiB' },
  { value: '524288', label: '512 KiB' },
  { value: '1048576', label: '1 MiB' },
  { value: '2097152', label: '2 MiB' },
  { value: '4194304', label: '4 MiB' },
  { value: '8388608', label: '8 MiB' },
]

export const DEDUP_HELP =
  'Off by default. When on, a VM disk flatten asks dataserv which chunks already exist and stores each chunk once. This adds one lookup call per flatten batch. A host picks up a change when it next attaches.'

// A VM disk volume works on any block size. Below this size it writes many small objects.
export const VM_DISK_RECOMMENDED_BLOCK_SIZE = 1 << 20
