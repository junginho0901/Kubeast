import type { EdgeRoute } from './elkLayout'

// Where the layout put things, as plain numbers: no React elements, so it can be kept and put on another render of the
// same graph.
export interface Placement {
  // a box's position (relative to its group container when it has one)
  positions: Record<string, { x: number; y: number }>
  // box id -> its group container's id
  parents: Record<string, string>
  groups: { id: string; key: string; x: number; y: number; width: number; height: number; count: number }[]
  // a routed line's route, by line id
  routes: Record<string, EdgeRoute>
}

interface Entry {
  placement: Placement
  // where a person dragged boxes to, kept with the layout they were dragged in
  moved: Record<string, { x: number; y: number }>
}

export const LAYOUT_CACHE_SIZE = 10

// The tab's memory of laid out graphs, least recently used out first. Never written to localStorage: the ids hold
// namespaces and object names, and a graph that changed leaves places nobody needs.
export class LayoutCache {
  private entries = new Map<string, Entry>()
  constructor(private readonly max = LAYOUT_CACHE_SIZE) {}

  get(key: string): Entry | undefined {
    const e = this.entries.get(key)
    if (e) {
      this.entries.delete(key)
      this.entries.set(key, e)
    }
    return e
  }

  set(key: string, placement: Placement) {
    this.entries.delete(key)
    this.entries.set(key, { placement, moved: {} })
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value as string)
  }

  setMoved(key: string, id: string, at: { x: number; y: number }) {
    const e = this.entries.get(key)
    if (e) e.moved = { ...e.moved, [id]: at }
  }

  resetMoved(key: string) {
    const e = this.entries.get(key)
    if (e) e.moved = {}
  }

  movedOf(key: string): Record<string, { x: number; y: number }> {
    return this.entries.get(key)?.moved ?? {}
  }

  // what another cluster laid out is of no use to this one
  keepCluster(cluster: string) {
    for (const k of [...this.entries.keys()]) if (!k.startsWith(`${cluster}\u0000`)) this.entries.delete(k)
  }

  clear() {
    this.entries.clear()
  }

  get size() {
    return this.entries.size
  }
}

export const layoutCache = new LayoutCache()

// FNV-1a: a short key for a long description of the graph's structure
function hash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

export const layoutKey = (cluster: string, structure: string[]) => `${cluster}\u0000${structure.length}.${hash(structure.join('\n'))}`

// layoutOnce: the placement kept for `key`, else the one `compute` makes (kept). `cached` says which.
export async function layoutOnce(cache: LayoutCache, key: string, compute: () => Promise<Placement>): Promise<{ placement: Placement; cached: boolean }> {
  const hit = cache.get(key)
  if (hit) return { placement: hit.placement, cached: true }
  const placement = await compute()
  cache.set(key, placement)
  return { placement, cached: false }
}
