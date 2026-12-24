// How long the Resource Graph takes, in this tab's memory only (the last 100 of each: nothing is stored or sent).
export type TimingKind = 'read' | 'layout' | 'draw'
export interface Timing { ms: number; nodes: number; edges: number; cached: boolean; at: number }

const KEEP = 100
export const RECENT = 20

const runs: Record<TimingKind, Timing[]> = { read: [], layout: [], draw: [] }
const listeners = new Set<() => void>()

export function recordTiming(kind: TimingKind, ms: number, meta: { nodes: number; edges: number; cached?: boolean }) {
  const list = runs[kind]
  list.push({ ms, nodes: meta.nodes, edges: meta.edges, cached: !!meta.cached, at: Date.now() })
  if (list.length > KEEP) list.splice(0, list.length - KEEP)
  for (const l of [...listeners]) l()
}

export interface TimingStats { count: number; mean: number; min: number; max: number; recent: Timing[] }

export function timingStats(kind: TimingKind): TimingStats {
  const list = runs[kind]
  if (list.length === 0) return { count: 0, mean: 0, min: 0, max: 0, recent: [] }
  const ms = list.map((r) => r.ms)
  return { count: list.length, mean: ms.reduce((a, b) => a + b, 0) / list.length, min: Math.min(...ms), max: Math.max(...ms), recent: list.slice(-RECENT).reverse() }
}

export function subscribeTimings(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function clearTimings() {
  for (const k of Object.keys(runs) as TimingKind[]) runs[k] = []
  for (const l of [...listeners]) l()
}

// now() in ms from a clock that only goes forward
export const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
