import type { BadgeVariant } from '#lib/components/ui/badge/index.js'

export const VOLUME_TYPE_OPTIONS = [
  { value: 'general', label: 'General' },
  { value: 'iceberg', label: 'Iceberg' },
  { value: 'lance', label: 'Lance' },
  { value: 'vm_disk', label: 'VM disk' },
]

// Lake volumes (Iceberg, Lance) use the primary badge. A VM disk volume uses
// the outline badge. A POSIX volume or an unknown type uses the neutral badge.
export function volumeTypeVariant(type: string | undefined): BadgeVariant {
  if (type === 'iceberg' || type === 'lance') return 'primary'
  if (type === 'vm_disk') return 'outline'
  return 'secondary'
}

// Display label for a volume type. An unknown type shows its raw value.
export function volumeTypeLabel(type: string | undefined): string {
  if (!type) return ''
  return VOLUME_TYPE_OPTIONS.find((o) => o.value === type)?.label ?? type
}

// A VM disk volume has no inodes and no mount. It is served by the vm_disk agent.
export function isVmDiskVolume(type: string | undefined): boolean {
  return type === 'vm_disk'
}
