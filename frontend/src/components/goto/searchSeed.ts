import { NON_LISTABLE } from '@/components/search/nonListable'

// What the Go to window puts in the address of Advanced Search: ?q= (the expression), ?types= (resource types, comma
// separated) and ?namespace=. A missing `types` leaves the types chosen as they are: the read is never widened quietly.

export type SearchSeed = { q?: string; types?: string[]; namespace?: string }

const TYPE_MAX = 40
const TYPE_OK = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/

/** The seed an address holds, or null when it holds none of the three. */
export function searchSeed(search: string): SearchSeed | null {
  const p = new URLSearchParams(search)
  const seed: SearchSeed = {}
  const q = p.get('q')
  if (q && q.trim()) seed.q = q
  const types = (p.get('types') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && TYPE_OK.test(s) && !NON_LISTABLE.has(s))
    .slice(0, TYPE_MAX)
  if (types.length > 0) seed.types = [...new Set(types)]
  const ns = p.get('namespace')
  if (ns && /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(ns)) seed.namespace = ns
  return Object.keys(seed).length > 0 ? seed : null
}
