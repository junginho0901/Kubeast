// The "search traces of this service" links of an empty call table: the services the traces in hand name, the busiest
// first, each as an Explore address that runs one TraceQL search when it is followed. Nothing is read to draw them.

import { exploreHref } from '@/utils/signalLinks'
import { quote } from '../explore/builders/tempoBuilder'
import type { TraceAnswer } from './traceModel'

export const SEARCH_LINK_MAX = 3
const MARGIN_MS = 15 * 60_000

export interface ServiceSearch {
  service: string
  href: string
}

export function serviceSearches(traces: Pick<TraceAnswer, 'spans'>[], cluster?: string): ServiceSearch[] {
  const counts = new Map<string, number>()
  let from = Infinity
  let to = -Infinity
  for (const t of traces) {
    for (const s of t.spans ?? []) {
      if (s.service) counts.set(s.service, (counts.get(s.service) ?? 0) + 1)
      const start = Date.parse(s.start)
      if (Number.isNaN(start)) continue
      from = Math.min(from, start)
      to = Math.max(to, start + Math.max(0, s.durationMs || 0))
    }
  }
  if (!Number.isFinite(from)) return []
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, SEARCH_LINK_MAX)
  return top.map(([service]) => ({
    service,
    href: exploreHref({ store: 'tempo', expr: `{ resource.service.name = ${quote(service)} }`, kind: 'traces', from: from - MARGIN_MS, to: to + MARGIN_MS, ...(cluster ? { cluster } : {}) }),
  }))
}
