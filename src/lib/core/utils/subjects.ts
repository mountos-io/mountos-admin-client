import UserIcon from '@lucide/svelte/icons/user'
import DatabaseIcon from '@lucide/svelte/icons/database'
import BuildingIcon from '@lucide/svelte/icons/building'
import HardDriveIcon from '@lucide/svelte/icons/hard-drive'
import ShieldIcon from '@lucide/svelte/icons/shield'
import GlobeIcon from '@lucide/svelte/icons/globe'
import KeyIcon from '@lucide/svelte/icons/key'
import MonitorIcon from '@lucide/svelte/icons/monitor'
import ServerIcon from '@lucide/svelte/icons/server'
import ScrollIcon from '@lucide/svelte/icons/scroll'
import ChartBarIcon from '@lucide/svelte/icons/chart-bar'
import GitForkIcon from '@lucide/svelte/icons/git-fork'
import GaugeIcon from '@lucide/svelte/icons/gauge'
import LayersIcon from '@lucide/svelte/icons/layers'

/** `color` is for fills and borders. `textColor` has enough contrast for text on a page surface. */
export type SubjectMeta = { color: string; textColor: string; icon: typeof UserIcon }

function pastel(token: string, icon: typeof UserIcon): SubjectMeta {
  return { color: `var(--pastel-${token})`, textColor: `var(--pastel-${token}-text)`, icon }
}

const fallback: SubjectMeta = { color: 'var(--muted-foreground)', textColor: 'var(--muted-foreground)', icon: ServerIcon }

export const subjectMeta: Record<string, SubjectMeta> = {
  user:           pastel('user', UserIcon),
  volume:         pastel('volume', DatabaseIcon),
  account:        pastel('account', BuildingIcon),
  storage:        pastel('storage', HardDriveIcon),
  role:           pastel('role', ShieldIcon),
  region:         pastel('region', GlobeIcon),
  'region.cluster': pastel('region', LayersIcon),
  mount:          pastel('mount', HardDriveIcon),
  'volume.key':   pastel('volume-key', KeyIcon),
  session:        pastel('session', MonitorIcon),
  node:           pastel('node', ServerIcon),
  license:        pastel('license', ScrollIcon),
  'volume.stats': pastel('volume-stats', ChartBarIcon),
  'volume.fork':  pastel('volume-fork', GitForkIcon),
  quota:          pastel('quota', GaugeIcon),
}

export const allSubjects = Object.keys(subjectMeta)

export function getSubjectMeta(subject?: string): SubjectMeta {
  return subjectMeta[subject ?? ''] ?? fallback
}

export function getSubjectTextColor(subject?: string): string {
  return subjectMeta[subject ?? '']?.textColor ?? fallback.textColor
}
