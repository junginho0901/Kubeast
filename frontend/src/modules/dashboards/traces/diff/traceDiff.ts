// Two traces side by side: their spans matched by where they sit (the service and name of the span and of each
// ancestor, with an index among spans of the same path), and for each path the time in one against the other. Both
// traces are the ones already read; nothing here reads more. A span whose parent was not read starts a path of its own.

import type { TraceAnswer, TraceSpan } from '../traceModel'

export type DiffState = 'same' | 'slower' | 'faster' | 'only_a' | 'only_b'

export interface DiffRow {
  // "service name" of each span from the top down, joined by " > ", with "#n" when a path repeats
  path: string
  depth: number
  service: string
  name: string
  a?: TraceSpan
  b?: TraceSpan
  // how many spans of this path each trace holds (a repeated path is a row a span, "#n"); 0 where the trace has none
  countA: number
  countB: number
  // b minus a in ms; 0 when a span is on one side only
  deltaMs: number
  state: DiffState
}

export interface TraceDiff {
  rows: DiffRow[]
  a: { spans: number; services: string[]; durationMs: number; errors: number }
  b: { spans: number; services: string[]; durationMs: number; errors: number }
  onlyA: number
  onlyB: number
  // the largest change in time among the matched rows, null when none matched
  biggest: DiffRow | null
}

// a difference smaller than this share of the slower span, or 1 ms, reads as the same
export const SAME_SHARE = 0.05

const startOf = (s: TraceSpan) => {
  const t = Date.parse(s.start)
  return Number.isNaN(t) ? 0 : t
}

const label = (s: TraceSpan) => `${s.service ?? ''} ${s.name}`.trim()

function keyed(trace: Pick<TraceAnswer, 'spans'>): Map<string, { span: TraceSpan; depth: number }> {
  const spans = trace.spans ?? []
  const byId = new Map(spans.map((s) => [s.spanId, s]))
  const ordered = [...spans].sort((x, y) => startOf(x) - startOf(y) || x.spanId.localeCompare(y.spanId))
  const pathOf = new Map<string, { path: string; depth: number }>()
  const out = new Map<string, { span: TraceSpan; depth: number }>()
  const seen = new Map<string, number>()
  const resolve = (s: TraceSpan, guard: Set<string>): { path: string; depth: number } => {
    const cached = pathOf.get(s.spanId)
    if (cached) return cached
    const parent = s.parentSpanId && s.parentSpanId !== s.spanId ? byId.get(s.parentSpanId) : undefined
    let res: { path: string; depth: number }
    if (parent && !guard.has(parent.spanId)) {
      guard.add(s.spanId)
      const up = resolve(parent, guard)
      res = { path: `${up.path} > ${label(s)}`, depth: up.depth + 1 }
    } else res = { path: label(s), depth: 0 }
    pathOf.set(s.spanId, res)
    return res
  }
  for (const s of ordered) {
    const { path, depth } = resolve(s, new Set())
    const n = (seen.get(path) ?? 0) + 1
    seen.set(path, n)
    out.set(n === 1 ? path : `${path} #${n}`, { span: s, depth })
  }
  return out
}

const side = (t: Pick<TraceAnswer, 'spans'>) => {
  const spans = t.spans ?? []
  let start = Infinity
  let end = -Infinity
  for (const s of spans) {
    start = Math.min(start, startOf(s))
    end = Math.max(end, startOf(s) + Math.max(0, s.durationMs || 0))
  }
  return {
    spans: spans.length,
    services: [...new Set(spans.map((s) => s.service || '').filter(Boolean))].sort(),
    durationMs: Number.isFinite(start) ? end - start : 0,
    errors: spans.filter((s) => s.status === 'ERROR').length,
  }
}

const basePath = (key: string) => key.replace(/ #\d+$/, '')

/** The spans a trace holds of each path (the key of keyed() without its "#n"). */
function pathCounts(k: Map<string, unknown>): Map<string, number> {
  const out = new Map<string, number>()
  for (const key of k.keys()) out.set(basePath(key), (out.get(basePath(key)) ?? 0) + 1)
  return out
}

export function diffTraces(a: Pick<TraceAnswer, 'spans'>, b: Pick<TraceAnswer, 'spans'>): TraceDiff {
  const ka = keyed(a)
  const kb = keyed(b)
  const ca = pathCounts(ka)
  const cb = pathCounts(kb)
  const countsOf = (path: string) => ({ countA: ca.get(basePath(path)) ?? 0, countB: cb.get(basePath(path)) ?? 0 })
  const rows: DiffRow[] = []
  for (const [path, x] of ka) {
    const y = kb.get(path)
    if (!y) {
      rows.push({ path, depth: x.depth, service: x.span.service ?? '', name: x.span.name, a: x.span, ...countsOf(path), deltaMs: 0, state: 'only_a' })
      continue
    }
    const delta = (y.span.durationMs || 0) - (x.span.durationMs || 0)
    const slower = Math.max(x.span.durationMs || 0, y.span.durationMs || 0)
    const same = Math.abs(delta) < Math.max(1, slower * SAME_SHARE)
    rows.push({ path, depth: x.depth, service: x.span.service ?? '', name: x.span.name, a: x.span, b: y.span, ...countsOf(path), deltaMs: delta, state: same ? 'same' : delta > 0 ? 'slower' : 'faster' })
  }
  for (const [path, y] of kb) if (!ka.has(path)) rows.push({ path, depth: y.depth, service: y.span.service ?? '', name: y.span.name, b: y.span, ...countsOf(path), deltaMs: 0, state: 'only_b' })
  // matched rows by the size of the change first, then the spans on one side, each by their time
  const weight = (r: DiffRow) => (r.a && r.b ? Math.abs(r.deltaMs) : Math.max(r.a?.durationMs ?? 0, r.b?.durationMs ?? 0))
  rows.sort((x, y) => weight(y) - weight(x) || x.path.localeCompare(y.path))
  const matched = rows.filter((r) => r.a && r.b)
  const biggest = matched.reduce<DiffRow | null>((m, r) => (!m || Math.abs(r.deltaMs) > Math.abs(m.deltaMs) ? r : m), null)
  return {
    rows,
    a: side(a),
    b: side(b),
    onlyA: rows.filter((r) => r.state === 'only_a').length,
    onlyB: rows.filter((r) => r.state === 'only_b').length,
    biggest: biggest && biggest.state !== 'same' ? biggest : null,
  }
}
