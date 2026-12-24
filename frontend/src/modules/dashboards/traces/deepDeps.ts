// How deep the services call each other, as far as the traces in hand show it: an edge is a span whose parent span is
// in the same trace and belongs to another service. A span whose parent was not read adds no edge, so this is an
// approximation drawn from N traces ("by N traces"), not the service map's counts and not the whole system.

import type { TraceAnswer, TraceSpan } from './traceModel'

export interface DepEdge {
  from: string
  to: string
  calls: number
  // traces in which the edge appears
  traces: number
  // the calls whose callee span says it failed
  errors: number
}

export interface DeepDeps {
  // the traces the figures come from
  basedOn: number
  edges: DepEdge[]
  // the longest chain of different services one trace shows, and the services on it
  depth: number
  chain: string[]
  // the services with any failed span, a call into them or not
  failed: string[]
}

/** The edges on the way to a service or from it: the callers above it and the callees below it, not their other branches. */
export function focusEdges(edges: DepEdge[], service: string): DepEdge[] {
  const reach = (next: (e: DepEdge) => [string, string]): Set<string> => {
    const seen = new Set<string>([service])
    for (let grew = true; grew;) {
      grew = false
      for (const e of edges) {
        const [a, b] = next(e)
        if (seen.has(a) && !seen.has(b)) {
          seen.add(b)
          grew = true
        }
      }
    }
    return seen
  }
  const below = reach((e) => [e.from, e.to])
  const above = reach((e) => [e.to, e.from])
  return edges.filter((e) => (below.has(e.from) && below.has(e.to)) || (above.has(e.from) && above.has(e.to)))
}

export function deepDeps(traces: Pick<TraceAnswer, 'spans'>[]): DeepDeps {
  const edges = new Map<string, DepEdge>()
  let chain: string[] = []
  const failed = new Set<string>()
  for (const trace of traces) {
    const spans = trace.spans ?? []
    const byId = new Map<string, TraceSpan>(spans.map((s) => [s.spanId, s]))
    const here = new Set<string>()
    const out = new Map<string, Set<string>>()
    for (const s of spans) {
      if (s.status === 'ERROR' && s.service) failed.add(s.service)
      const p =s.parentSpanId && s.parentSpanId !== s.spanId ? byId.get(s.parentSpanId) : undefined
      if (!p || !p.service || !s.service || p.service === s.service) continue
      const key = `${p.service}\n${s.service}`
      const e = edges.get(key) ?? { from: p.service, to: s.service, calls: 0, traces: 0, errors: 0 }
      e.calls++
      if (s.status === 'ERROR') e.errors++
      if (!here.has(key)) {
        e.traces++
        here.add(key)
      }
      edges.set(key, e)
      const set = out.get(p.service) ?? new Set<string>()
      set.add(s.service)
      out.set(p.service, set)
    }
    // the longest path without a repeated service, depth first with a visited set so a cycle ends
    const walk = (svc: string, seen: string[]): string[] => {
      let best = seen
      for (const next of out.get(svc) ?? []) {
        if (seen.includes(next)) continue
        const got = walk(next, [...seen, next])
        if (got.length > best.length) best = got
      }
      return best
    }
    for (const svc of out.keys()) {
      const got = walk(svc, [svc])
      if (got.length > chain.length) chain = got
    }
  }
  const list = [...edges.values()].sort((a, b) => b.calls - a.calls || a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
  return { basedOn: traces.length, edges: list, depth: chain.length, chain, failed: [...failed].sort() }
}
