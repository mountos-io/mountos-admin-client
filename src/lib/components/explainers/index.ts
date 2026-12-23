import type { Component } from 'svelte'

// Single source for the "How it works" explainers, reused by the desktop modal
// (HowItWorks.svelte) and the static page (/how-it-works/[topic]). The diagrams
// load on demand, so a page with the button does not pay for them.
export type ExplainerTopic = 'block-storage' | 'copyset' | 'storage-type' | 'region' | 'system'

export const EXPLAINERS: Record<
  ExplainerTopic,
  { title: string; description: string; load: () => Promise<{ default: Component }>; fullPage?: boolean }
> = {
  system: {
    title: 'How it all fits together',
    description: 'Partners and admins drive the HUB, clients discover there once, and all data flows inside the region and its object storage.',
    load: () => import('./SystemExplainer.svelte'),
    // the whole-system diagram is too dense for the modal, always show the full page
    fullPage: true,
  },
  'block-storage': {
    title: 'How block storage works',
    description: "A storage's copysets form a shared pool, admin-adjustable in count. Each volume draws its own working set from that pool, so volumes can share copysets.",
    load: () => import('./BlockStorageExplainer.svelte'),
  },
  copyset: {
    title: 'How copyset registration works',
    description: 'Register one pair of servers at a time, or many at once.',
    load: () => import('./CopysetExplainer.svelte'),
  },
  'storage-type': {
    title: 'Object vs block storage',
    description: 'Both use the same S3-compatible object store. Block hides it behind a caching facade.',
    load: () => import('./StorageTypeExplainer.svelte'),
  },
  region: {
    title: 'HUB, region, and clusters',
    description: "The global HUB answers discovery. A region owns its database and vault. Clusters partition the region's volume load.",
    load: () => import('./RegionExplainer.svelte'),
  },
}

export function isExplainerTopic(t: string): t is ExplainerTopic {
  return t in EXPLAINERS
}

export const explainerHref = (t: ExplainerTopic) => `/how-it-works/${t}`
