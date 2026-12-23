// The series the store keeps of its heaviest metrics, as "Why heavy" (Cardinality.tsx, 8-7) read them. Cardinality writes them
// here when its read answers; nothing here asks the store, so a list is ordered by series count only once that was asked.

import type { TsdbAnswer } from './Cardinality'
import { onSessionChange } from '@/services/auth'

const held = new Map<string, Map<string, number>>()
// what one person's "Why heavy" read must not outlive: signing out or in as another person forgets it
onSessionChange(() => held.clear())
const NONE: ReadonlyMap<string, number> = new Map()

/** The heaviest metrics of an answer by series, by name. */
export function seriesCountsOf(answer: Pick<TsdbAnswer, 'status'> | null | undefined): Map<string, number> {
  return new Map((answer?.status?.series_by_metric ?? []).map((c) => [c.name, c.value]))
}

/** Keeps what "Why heavy" read for a cluster (an answer with none clears it). */
export function rememberSeriesCounts(cluster: string, answer: Pick<TsdbAnswer, 'status'> | null | undefined): void {
  const counts = seriesCountsOf(answer)
  if (counts.size === 0) held.delete(cluster)
  else held.set(cluster, counts)
}

/** What "Why heavy" has read for the cluster; empty until it was asked. Not a hook: it reads at the render that calls it. */
export function heldSeriesCounts(cluster: string): ReadonlyMap<string, number> {
  return held.get(cluster) ?? NONE
}

/** The metrics with the counted ones first, the heaviest first; the others keep the order they came in. Without counts, as they came. */
export function orderBySeries<T extends { name: string }>(items: readonly T[], counts: ReadonlyMap<string, number> | undefined): T[] {
  if (!counts || counts.size === 0) return [...items]
  const known = items.filter((m) => counts.has(m.name)).sort((a, b) => (counts.get(b.name) as number) - (counts.get(a.name) as number))
  return [...known, ...items.filter((m) => !counts.has(m.name))]
}
