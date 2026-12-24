// The kind gallery's rules (2-16): which kinds it lists, in which section, which six come first, what a search matches and
// where the arrow keys go. The kinds are the model's own list (DRAWN_KINDS), kept to what the cluster can fill: a kind
// added there shows here by itself, in "other" until it is given a section below. Nothing here reads anything.

import { DRAWN_KINDS } from '../../model'
import { kindsOffered } from '../panel/sourceChoices'
import type { ObsSources } from '@/utils/obsSources'

/** The six most used kinds, in the order they are shown. */
export const COMMON_KINDS = ['timeseries', 'stat', 'gauge', 'table', 'barchart', 'piechart'] as const

export const SECTIONS = ['time', 'single', 'distribution', 'tables', 'logsTraces', 'topology', 'lists', 'text', 'other'] as const
export type SectionId = typeof SECTIONS[number]

const SECTION_OF: Record<string, SectionId> = {
  timeseries: 'time', trend: 'time', 'state-timeline': 'time', 'status-history': 'time',
  stat: 'single', gauge: 'single', bargauge: 'single',
  histogram: 'distribution', nativehistogram: 'distribution', heatmap: 'distribution', barchart: 'distribution', piechart: 'distribution', boxplot: 'distribution', xychart: 'distribution', candlestick: 'distribution',
  table: 'tables', datagrid: 'tables',
  logs: 'logsTraces', traces: 'logsTraces',
  nodeGraph: 'topology', hostmap: 'topology',
  alertlist: 'lists', dashlist: 'lists', annolist: 'lists',
  text: 'text',
  flamegraph: 'logsTraces', issues: 'lists', slo: 'single', canvas: 'other', geomap: 'other',
}

export const sectionOf = (kind: string): SectionId => SECTION_OF[kind] ?? 'other'

/** The kinds with a section of their own (a test holds this list to the model's). */
export const SECTIONED_KINDS = Object.keys(SECTION_OF)

/** The kinds the gallery lists: the model's, kept to the sources the cluster has (none = all); the kind in use stays. */
export function galleryKinds(sources: ObsSources | undefined, current?: string): string[] {
  return sources ? kindsOffered(sources, DRAWN_KINDS, current) : [...DRAWN_KINDS]
}

/** The six most used kinds that the list has. */
export const commonOf = (kinds: readonly string[]): string[] => COMMON_KINDS.filter((k) => kinds.includes(k))

export interface GallerySection {
  id: SectionId
  kinds: string[]
}

/**
 * The kinds a search leaves, in sections (empty ones left out). A word matches a kind's name, its one-line description,
 * its section's name or its id; every word of the search has to match. No search = all.
 */
export function gallerySections(kinds: readonly string[], query: string, words: (kind: string) => string): GallerySection[] {
  const needles = query.toLowerCase().split(/\s+/).filter(Boolean)
  const matches = (k: string) => {
    const hay = `${k} ${words(k)}`.toLowerCase()
    return needles.every((n) => hay.includes(n))
  }
  return SECTIONS.map((id) => ({ id, kinds: kinds.filter((k) => sectionOf(k) === id && matches(k)) })).filter((s) => s.kinds.length > 0)
}

/** Where the focus goes from the card at index (of count cards in reading order) on a key; null for a key it does not take. */
export function nextFocus(index: number, key: string, count: number, columns = 1): number | null {
  if (count <= 0) return null
  const clamp = (n: number) => Math.min(count - 1, Math.max(0, n))
  switch (key) {
    case 'ArrowRight': return clamp(index + 1)
    case 'ArrowLeft': return clamp(index - 1)
    case 'ArrowDown': return clamp(index + Math.max(1, columns))
    case 'ArrowUp': return clamp(index - Math.max(1, columns))
    case 'Home': return 0
    case 'End': return count - 1
    default: return null
  }
}
