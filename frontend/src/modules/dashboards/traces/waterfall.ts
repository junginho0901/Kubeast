// A trace's spans as the rows of a waterfall, as Grafana's trace view lays them: each span under its parent (a span
// whose parent is not among the spans read, outside the reader's scope or past the store's 300, is a top row), the
// children of a span by their start, and each row's bar placed on the trace's time from its first start to its last
// end. At most `max` rows, in that order; the rest are counted.

import type { TraceAnswer, TraceSpan } from './traceModel'

export const WATERFALL_MAX_SPANS = 200

/**
 * Whether a span answers a search: every word of it is found (any case) in the span's name, service, pod, namespace,
 * kind, status, ID or an attribute, as its text or as key=value. An empty search matches every span.
 */
export function spanMatches(span: TraceSpan, query: string): boolean {
  const words = searchWords(query)
  if (words.length === 0) return true
  const parts = [span.name, span.service, span.pod, span.namespace, span.kind, span.status, span.statusMessage, span.spanId]
  // `service=api` finds the spans of that service (the span filters of a traces panel write it so)
  if (span.service) parts.push(`service=${span.service}`)
  for (const [k, v] of Object.entries(span.attributes ?? {})) parts.push(v, `${k}=${v}`)
  const hay = parts.filter(Boolean).join('\n').toLowerCase()
  return words.every((w) => hay.includes(w))
}

/** The words of a search: split at spaces, a word in double quotes keeps its spaces (`"db.statement=select 1"`). Lower case. */
export function searchWords(query: string): string[] {
  const out: string[] = []
  for (const m of query.toLowerCase().matchAll(/(?:[^\s"]*"([^"]*)"?[^\s"]*)|\S+/g)) {
    const w = m[1] !== undefined ? m[0].replace(/"/g, '') : m[0]
    if (w !== '') out.push(w)
  }
  return out
}

/** The search text that finds a span by one attribute: `key=value`, the whole word quoted when the value holds a space or a quote. */
export function attributeFilter(key: string, value: string): string {
  const w = `${key}=${value}`
  return /[\s"]/.test(w) ? `"${w.replace(/"/g, '')}"` : w
}

export type ColorBasis = 'service' | 'status' | 'kind' | 'namespace' | 'host' | 'node' | 'container'
export const COLOR_BASES: readonly ColorBasis[] = ['service', 'status', 'kind', 'namespace', 'host', 'node', 'container']
export type ValueBasis = Exclude<ColorBasis, 'status'>

// the resource attribute each of the later bases reads from a span (as `key` or `resource.key`); the namespace is the span's own when it has one
const BASIS_ATTRIBUTE: Record<'namespace' | 'host' | 'node' | 'container', string> = {
  namespace: 'k8s.namespace.name', host: 'host.name', node: 'k8s.node.name', container: 'k8s.container.name',
}

/** The value of a span under a basis other than status: '' when it has none. */
export function basisValueOf(span: TraceSpan, basis: ValueBasis): string {
  if (basis === 'service') return span.service || ''
  if (basis === 'kind') return span.kind || ''
  const key = BASIS_ATTRIBUTE[basis]
  const attrs = span.attributes
  // the store's answer carries the resource values as fields of the span; a trace read from a file has them among its attributes
  const own = basis === 'namespace' ? span.namespace : basis === 'host' ? span.host : basis === 'node' ? span.node : span.container
  return own || attrs?.[key] || attrs?.[`resource.${key}`] || ''
}

/**
 * The colour token of a span's bar. By service (as before), kind, namespace, host, node or container, a token for each
 * value in sorted order, the neutral one for none; by status, green for OK, red for ERROR and neutral for unset. An ERROR
 * span is red whatever the basis.
 */
export function barToken(span: TraceSpan, basis: ColorBasis, tokens: ReadonlyMap<string, string>): string {
  if (span.status === 'ERROR') return 'state-crit'
  if (basis === 'status') return span.status === 'OK' ? 'state-ok' : 'neutral'
  return tokens.get(basisValueOf(span, basis)) ?? 'neutral'
}

/** The legend of a colour basis other than service: each value present with its token, ERROR red under every basis. */
export function legend(basis: ColorBasis, tokens: ReadonlyMap<string, string>, spans: readonly TraceSpan[], unset: string): { label: string; token: string }[] {
  const out: { label: string; token: string }[] = []
  if (spans.some((s) => s.status === 'ERROR')) out.push({ label: 'ERROR', token: 'state-crit' })
  if (basis === 'status') {
    if (spans.some((s) => s.status === 'OK')) out.push({ label: 'OK', token: 'state-ok' })
    if (spans.some((s) => s.status !== 'OK' && s.status !== 'ERROR')) out.push({ label: unset, token: 'neutral' })
    return out
  }
  for (const [v, token] of tokens) out.push({ label: v, token })
  if (spans.some((s) => !basisValueOf(s, basis) && s.status !== 'ERROR')) out.push({ label: unset, token: 'neutral' })
  return out
}

/** The values of a basis present among the spans, sorted: the legend and the token order of a basis (status has fixed colours). */
export function basisValues(spans: readonly TraceSpan[], basis: ValueBasis): string[] {
  return [...new Set(spans.map((s) => basisValueOf(s, basis)).filter((v) => v !== ''))].sort()
}

/** The row `step` places from the row of `id` among `rows` (-1 above, 1 below); undefined past either end or when `id` is not there. */
export function neighbour<T extends { span: TraceSpan }>(rows: readonly T[], id: string | null, step: -1 | 1): T | undefined {
  const i = rows.findIndex((r) => r.span.spanId === id)
  return i < 0 ? undefined : rows[i + step]
}

/**
 * The next (or previous) row that matched the search, wrapping at either end, starting after the row of `from` (the first
 * match going down, the last going up when `from` is not a row). Its place among the matches (1 based) comes with it.
 */
export function stepMatch(rows: readonly WaterfallRow[], matched: ReadonlySet<string>, from: string | null, step: -1 | 1): { row: WaterfallRow; place: number; of: number } | undefined {
  const at = rows.findIndex((r) => r.span.spanId === from)
  const hits: number[] = []
  rows.forEach((r, i) => { if (matched.has(r.span.spanId)) hits.push(i) })
  if (hits.length === 0) return undefined
  let pick: number
  if (at < 0) pick = step === 1 ? 0 : hits.length - 1
  else if (step === 1) pick = Math.max(0, hits.findIndex((i) => i > at))
  else pick = hits.filter((i) => i < at).length - 1 < 0 ? hits.length - 1 : hits.filter((i) => i < at).length - 1
  return { row: rows[hits[pick]], place: pick + 1, of: hits.length }
}

/** The ids of the rows above the row of `id` that hold it (its parent chain), for opening a row a fold hides. */
export function ancestorsOf(rows: readonly WaterfallRow[], id: string): string[] {
  const chain: WaterfallRow[] = []
  for (const r of rows) {
    while (chain.length > 0 && chain[chain.length - 1].depth >= r.depth) chain.pop()
    if (r.span.spanId === id) return chain.map((c) => c.span.spanId)
    chain.push(r)
  }
  return []
}

/**
 * Where a span's duration stands among the spans of the same service and name already read: its percentile (the share of
 * those spans no longer than it) and how many there are. Null below `minSamples` of them, where a percentile says nothing.
 * Worked out on the loaded spans only, with no read.
 */
export function durationPercentile(span: TraceSpan, spans: readonly TraceSpan[], minSamples = 5): { percentile: number; of: number } | null {
  const same = spans.filter((s) => s.name === span.name && (s.service || '') === (span.service || ''))
  if (same.length < minSamples) return null
  const d = Math.max(0, span.durationMs || 0)
  const notLonger = same.filter((s) => Math.max(0, s.durationMs || 0) <= d).length
  return { percentile: Math.round((notLonger / same.length) * 100), of: same.length }
}

/** The quantiles a comparison with the trace store asks for (one TraceQL metrics read, made when a person presses the button). */
export const STORE_QUANTILES: readonly number[] = [0.5, 0.9, 0.95, 0.99]
/** Half the window around a span's start the comparison reads, in ms. */
export const STORE_WINDOW_HALF_MS = 3_600_000

const traceqlString = (s: string) => `"${s.replace(/[\\"]/g, '\\$&')}"`

/** The TraceQL metrics query for the durations of the spans of this span's service and name in the store. */
export function storeCompareQuery(span: TraceSpan): string {
  const parts = [`name = ${traceqlString(span.name)}`]
  if (span.service) parts.unshift(`resource.service.name = ${traceqlString(span.service)}`)
  return `{ ${parts.join(' && ')} } | quantile_over_time(duration, ${STORE_QUANTILES.map((q) => String(q).replace(/^0/, '')).join(', ')})`
}

/** The read's range: an hour either side of the span's start, one step over it (the store's floor is 15 s). */
export function storeCompareRange(span: TraceSpan): { start: string; end: string; step: number } {
  const at = Date.parse(span.start)
  const mid = Number.isNaN(at) ? Date.now() : at
  return { start: new Date(mid - STORE_WINDOW_HALF_MS).toISOString(), end: new Date(mid + STORE_WINDOW_HALF_MS).toISOString(), step: (2 * STORE_WINDOW_HALF_MS) / 1000 }
}

/**
 * Where a duration stands among the store's quantiles of a TraceQL metrics answer (`p` or `quantile` label, the value in
 * seconds; the label holding the quantile is found by its value): the highest quantile it reaches and the lowest it does not, in percent, null at an end. Null when the answer
 * holds no quantile series.
 */
export function storePlace(durationMs: number, answer: { series?: { metric?: Record<string, string>; points?: { t: number; v: number }[] }[] }): { low: number | null; high: number | null } | null {
  const found: { q: number; ms: number }[] = []
  for (const s of answer.series ?? []) {
    // the label's name is the store's (Tempo's response docs name none): the one whose value is a quantile asked for
    const q = Object.values(s.metric ?? {}).map(Number.parseFloat).find((n) => STORE_QUANTILES.includes(n)) ?? Number.NaN
    const v = [...(s.points ?? [])].reverse().find((p) => Number.isFinite(p.v))?.v
    if (Number.isFinite(q) && q > 0 && q < 1 && v !== undefined) found.push({ q, ms: v * 1000 })
  }
  if (found.length === 0) return null
  found.sort((a, b) => a.q - b.q)
  const d = Math.max(0, durationMs || 0)
  const reached = found.filter((f) => f.ms <= d)
  const above = found.find((f) => f.ms > d)
  return { low: reached.length > 0 ? Math.round(reached[reached.length - 1].q * 100) : null, high: above ? Math.round(above.q * 100) : null }
}

export interface WaterfallRow {
  span: TraceSpan
  depth: number
  // the bar's left edge and width, in percent of the trace's time
  left: number
  width: number
  // the span has children among the spans read
  parent: boolean
}

export interface Waterfall {
  rows: WaterfallRow[]
  // spans read and not drawn (past max)
  more: number
  startMs: number
  durationMs: number
  services: string[]
}

const startOf = (s: TraceSpan) => {
  const t = Date.parse(s.start)
  return Number.isNaN(t) ? 0 : t
}

export function waterfallOf(trace: Pick<TraceAnswer, 'spans'>, max = WATERFALL_MAX_SPANS): Waterfall {
  const spans = trace.spans ?? []
  const ids = new Set(spans.map((s) => s.spanId))
  const children = new Map<string, TraceSpan[]>()
  const tops: TraceSpan[] = []
  for (const s of spans) {
    if (s.parentSpanId && s.parentSpanId !== s.spanId && ids.has(s.parentSpanId)) {
      const list = children.get(s.parentSpanId) ?? []
      list.push(s)
      children.set(s.parentSpanId, list)
    } else {
      tops.push(s)
    }
  }
  const byStart = (a: TraceSpan, b: TraceSpan) => startOf(a) - startOf(b) || a.spanId.localeCompare(b.spanId)
  let startMs = Infinity
  let endMs = -Infinity
  for (const s of spans) {
    startMs = Math.min(startMs, startOf(s))
    endMs = Math.max(endMs, startOf(s) + Math.max(0, s.durationMs || 0))
  }
  if (!Number.isFinite(startMs)) {
    startMs = 0
    endMs = 0
  }
  const total = Math.max(endMs - startMs, 1e-6)
  const rows: WaterfallRow[] = []
  const seen = new Set<string>()
  // depth first, without recursion: a trace of thousands of nested spans does not grow the stack
  const stack: { span: TraceSpan; depth: number }[] = [...tops].sort(byStart).reverse().map((span) => ({ span, depth: 0 }))
  while (stack.length > 0 && rows.length < max) {
    const { span, depth } = stack.pop() as { span: TraceSpan; depth: number }
    if (seen.has(span.spanId)) continue
    seen.add(span.spanId)
    const kids = children.get(span.spanId) ?? []
    rows.push({
      span, depth, parent: kids.length > 0,
      left: ((startOf(span) - startMs) / total) * 100,
      width: Math.max(0.2, (Math.max(0, span.durationMs || 0) / total) * 100),
    })
    for (const k of [...kids].sort(byStart).reverse()) stack.push({ span: k, depth: depth + 1 })
  }
  const services = [...new Set(spans.map((s) => s.service || '').filter((s) => s !== ''))].sort()
  return { rows, more: Math.max(0, spans.length - rows.length), startMs, durationMs: endMs - startMs, services }
}

/** The rows left after the spans in `collapsed` hide their descendants (the rows are in depth-first order). */
export function visibleRows(rows: WaterfallRow[], collapsed: ReadonlySet<string>): WaterfallRow[] {
  if (collapsed.size === 0) return rows
  const out: WaterfallRow[] = []
  let hideBelow = Infinity
  for (const r of rows) {
    if (r.depth > hideBelow) continue
    hideBelow = Infinity
    out.push(r)
    if (r.parent && collapsed.has(r.span.spanId)) hideBelow = r.depth
  }
  return out
}

/** The spans below each span among the rows: how many a collapsed row hides. */
export function descendantCounts(rows: WaterfallRow[]): Map<string, number> {
  const counts = new Map<string, number>()
  const stack: { id: string; depth: number }[] = []
  for (const r of rows) {
    while (stack.length > 0 && stack[stack.length - 1].depth >= r.depth) stack.pop()
    for (const a of stack) counts.set(a.id, (counts.get(a.id) ?? 0) + 1)
    stack.push({ id: r.span.spanId, depth: r.depth })
  }
  return counts
}

/** The time axis: `parts` + 1 marks from 0 to the trace's duration, each with its place in percent and its offset in ms. */
export function timeTicks(durationMs: number, parts = 4): { left: number; ms: number }[] {
  const d = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0)
  return Array.from({ length: parts + 1 }, (_, i) => ({ left: (i / parts) * 100, ms: (d * i) / parts }))
}

/**
 * The collapsed set after one more level is opened: the folded spans of the shallowest depth among those that are shown
 * (a span folded inside another folded span is not shown, so it waits for its turn). The same set when nothing is folded.
 */
export function expandOneLevel(rows: WaterfallRow[], collapsed: ReadonlySet<string>): ReadonlySet<string> {
  const shown = visibleRows(rows, collapsed).filter((r) => r.parent && collapsed.has(r.span.spanId))
  if (shown.length === 0) return collapsed
  const depth = Math.min(...shown.map((r) => r.depth))
  const open = new Set(shown.filter((r) => r.depth === depth).map((r) => r.span.spanId))
  return new Set([...collapsed].filter((id) => !open.has(id)))
}
