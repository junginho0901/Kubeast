// What the builder tells a person about the metric they picked and the operations they chain: the kind of the metric
// (from the store's metadata, else its name), the operations that suit it, the warnings of a chain that will not give
// what it looks like, and the query in words. All fixed rules of the language; nothing is read from the store here.

import { OPERATIONS, isRangeOperation, specOf, type BuilderState, type Operation } from './model'
import { isComplete, render } from './promql'

export type MetricKind = 'counter' | 'gauge' | 'histogramBucket' | 'histogram' | 'summary' | 'unknown'

/** The kind of a metric from the type the store keeps for it, else from the way its name ends. */
export function metricKind(name: string, type?: string): MetricKind {
  const t = (type ?? '').toLowerCase()
  if (name.endsWith('_bucket')) return 'histogramBucket'
  // the server gives a histogram's and a summary's _count and _sum series their type; they count up
  if ((t === 'histogram' || t === 'summary') && /_(count|sum)$/.test(name)) return 'counter'
  // a gauge histogram's go up and down
  if (t === 'gaugehistogram' && /_(count|sum)$/.test(name)) return 'gauge'
  if (t === 'counter') return 'counter'
  if (t === 'histogram' || t === 'gaugehistogram') return 'histogram'
  if (t === 'summary') return 'summary'
  if (t === 'gauge') return 'gauge'
  if (/_(total|count|sum)$/.test(name)) return 'counter'
  // the store may answer `unknown` or `untyped`: that is no gauge
  return 'unknown'
}

export interface OperationHint {
  id: string
  // dashboards.builder.hint.<reason>
  reason: string
  // the grouping labels a suggestion starts with (sum by (le) for a histogram)
  labels?: string[]
}

const hasRange = (s: BuilderState) => s.operations.some(isRangeOperation)
const hasAggregation = (s: BuilderState) => s.operations.some((o) => specOf(o.id)?.kind === 'aggregation')
const last = (s: BuilderState): Operation | undefined => s.operations[s.operations.length - 1]

/** The operations to offer first for the chain so far, each with the reason it suits. */
export function suggestOperations(kind: MetricKind, state: BuilderState): OperationHint[] {
  const out: OperationHint[] = []
  const end = last(state)
  const ended = end ? specOf(end.id) : undefined
  if (!state.metric) return out
  if (kind === 'counter' && !hasRange(state)) out.push({ id: 'rate', reason: 'counterRate' }, { id: 'increase', reason: 'counterIncrease' }, { id: 'irate', reason: 'counterIrate' })
  if (kind === 'histogramBucket') {
    if (!hasRange(state)) out.push({ id: 'rate', reason: 'bucketRate' })
    else if (!hasAggregation(state)) out.push({ id: 'sum', reason: 'bucketSumByLe', labels: ['le'] })
    else if (!state.operations.some((o) => o.id === 'histogram_quantile')) out.push({ id: 'histogram_quantile', reason: 'bucketQuantile' })
  }
  if (kind === 'histogram') out.push({ id: 'histogram_quantile', reason: 'baseNeedsBucket' })
  if (kind === 'gauge' || kind === 'unknown') {
    if (!hasAggregation(state)) out.push({ id: 'sum', reason: 'gaugeSum' }, { id: 'avg', reason: 'gaugeAvg' }, { id: 'max', reason: 'gaugeMax' })
    if (!hasRange(state)) out.push({ id: 'avg_over_time', reason: 'gaugeOverTime' }, { id: 'max_over_time', reason: 'gaugeMaxOverTime' })
  }
  if (kind === 'summary') out.push({ id: 'rate', reason: 'summaryRate' })
  if (hasRange(state) && !hasAggregation(state) && kind !== 'histogramBucket') out.push({ id: 'sum', reason: 'afterRateSum' }, { id: 'topk', reason: 'afterRateTopk' })
  if (ended?.group === 'aggregate' && kind !== 'histogramBucket') out.push({ id: 'topk', reason: 'afterAggregateTopk' })
  if (ended && (ended.group === 'aggregate' || ended.group === 'range')) out.push({ id: 'query', reason: 'ratioWithQuery' })
  const seen = new Set<string>()
  return out.filter((h) => (seen.has(h.id) ? false : (seen.add(h.id), true)))
}

const signature = (id: string): string => {
  const spec = specOf(id)
  return spec ? `${spec.kind}:${spec.params.map((p) => p.name).join(',')}` : ''
}

/**
 * The text a step's preview sends: the step's query written the way the panel's read sends it. A query that still holds a
 * `$` after that (a variable nobody can write, a textbox's value) is no query to a store, so it is not previewed ('').
 */
export function previewQuery(text: string, resolve?: (expr: string) => string): string {
  const sent = resolve ? resolve(text) : text
  return sent.trim() === '' || sent.includes('$') ? '' : sent
}

/** For each step of the explanation, the query its preview sends ('' where there is none to send). */
export function stepQueries(state: BuilderState, resolve?: (expr: string) => string): string[] {
  return stepStates(state).map((part) => (isComplete(part) ? previewQuery(render(part), resolve) : ''))
}

const RANGE_FAMILIES: readonly string[][] = [
  ['rate', 'irate', 'increase'],
  OPERATIONS.filter((o) => o.kind === 'range' && o.id.endsWith('_over_time') && o.params.length === 1).map((o) => o.id),
]

/** The operations a given one can be swapped for in place: the same kind taking the same parameters (rate, irate, increase). */
export function swapChoices(id: string): string[] {
  const spec = specOf(id)
  if (!spec || !['range', 'aggregation', 'function', 'quantile'].includes(spec.kind) || spec.id === 'histogram_quantile') return []
  // range functions mean different things (a per-second rate, a value over time), so each family swaps within itself only
  if (spec.kind === 'range') return RANGE_FAMILIES.find((f) => f.includes(id)) ?? []
  const sig = signature(id)
  return OPERATIONS.filter((o) => o.id !== 'histogram_quantile' && signature(o.id) === sig).map((o) => o.id)
}

/** The operation as another of its swap choices, keeping what it holds (the range, the grouping), else the other's defaults. */
export function swapOperation(op: Operation, to: string): Operation {
  const spec = specOf(to)
  if (!spec || !swapChoices(op.id).includes(to)) return op
  return { ...op, id: to, params: spec.params.map((p, i) => op.params[i] ?? p.default) }
}

export type WarningCode = 'rangeNotFirst' | 'rateOnGauge' | 'counterRaw' | 'quantileNeedsLe' | 'quantileNeedsBucket' | 'incompleteQuery' | 'secondRange'

export interface Warning {
  code: WarningCode
  // the operation it is about
  at?: number
}

/** Chains that are valid PromQL but do not give what they look like, or that the query language will refuse. */
export function warnings(state: BuilderState, kind: MetricKind): Warning[] {
  const out: Warning[] = []
  state.operations.forEach((op, i) => {
    const spec = specOf(op.id)
    if (!spec) return
    if (spec.kind === 'range' && i > 0) out.push({ code: state.operations[0] && isRangeOperation(state.operations[0]) ? 'secondRange' : 'rangeNotFirst', at: i })
    if (spec.kind === 'query' && op.nested && !op.nested.metric) out.push({ code: 'incompleteQuery', at: i })
    if (op.id === 'histogram_quantile') {
      const before = state.operations.slice(0, i)
      const grouped = before.some((o) => specOf(o.id)?.kind === 'aggregation' && !o.without && (o.labels ?? []).includes('le'))
      const ungrouped = !before.some((o) => specOf(o.id)?.kind === 'aggregation')
      if (!grouped && !ungrouped) out.push({ code: 'quantileNeedsLe', at: i })
      if (kind !== 'histogramBucket' && kind !== 'unknown') out.push({ code: 'quantileNeedsBucket', at: i })
    }
  })
  const first = state.operations[0]
  if (first && ['rate', 'irate', 'increase'].includes(first.id) && kind === 'gauge') out.push({ code: 'rateOnGauge', at: 0 })
  if (kind === 'counter' && state.metric && !hasRange(state) && state.operations.length > 0) out.push({ code: 'counterRaw' })
  return out
}

export interface ExplainStep {
  // dashboards.builder.explain.<key>
  key: string
  params: Record<string, string>
  // an aggregation's grouping, said after its sentence: dashboards.builder.explain.group.<key>
  group?: { key: 'by' | 'without'; labels: string }
}

const LABEL_KEYS = { '=': 'labelEq', '!=': 'labelNe', '=~': 'labelRe', '!~': 'labelNre' } as const

const text = (v: string[] | undefined) => (v && v.length ? v.join(', ') : '')

/** The query in words, one line for the metric and its filters and one for each operation, by fixed sentences. */
export function explain(state: BuilderState): ExplainStep[] {
  const out: ExplainStep[] = []
  if (!state.metric) return out
  const filters = state.labels.filter((l) => l.label)
  out.push({ key: 'metric', params: { metric: state.metric } })
  for (const f of filters) out.push({ key: LABEL_KEYS[f.op], params: { label: f.label, value: f.value } })
  if (state.offset) out.push({ key: 'offset', params: { offset: state.offset } })
  for (const op of state.operations) {
    const spec = specOf(op.id)
    if (!spec) continue
    const p = op.params
    if (spec.kind === 'scalar') out.push({ key: 'scalar', params: { operator: p[0] ?? '', value: p[1] ?? '' } })
    else if (spec.kind === 'query') {
      out.push({ key: 'query', params: { operator: p[0] ?? '', query: op.nested?.metric ?? '' } })
      const m = op.matching
      if (m) {
        out.push({ key: m.mode === 'on' ? 'matchOn' : 'matchIgnoring', params: { labels: m.labels.join(', ') } })
        if (m.group) out.push({ key: m.group === 'left' ? 'groupLeft' : 'groupRight', params: { extra: (m.extra ?? []).join(', ') } })
      }
    }
    else {
      const by = text(op.labels)
      out.push({ key: `op.${op.id}`, params: { range: p[0] ?? '', n: p[0] ?? '', extra: p[1] ?? '' }, ...(by ? { group: { key: op.without ? 'without' : 'by', labels: by } } : {}) })
    }
  }
  return out
}

/** For each step `explain` gives, the query as far as that step: the metric, then each filter, the offset, each operation. */
export function stepStates(state: BuilderState): BuilderState[] {
  if (!state.metric) return []
  const filters = state.labels.filter((l) => l.label)
  const head: BuilderState = { metric: state.metric, labels: [], operations: [] }
  const out: BuilderState[] = [head]
  filters.forEach((_, i) => out.push({ ...head, labels: filters.slice(0, i + 1) }))
  const selector: BuilderState = { ...head, labels: filters }
  if (state.offset) out.push({ ...selector, offset: state.offset })
  const base: BuilderState = state.offset ? { ...selector, offset: state.offset } : selector
  state.operations.forEach((op, i) => {
    const spec = specOf(op.id)
    if (!spec) return
    const upTo = { ...base, operations: state.operations.slice(0, i + 1) }
    out.push(upTo)
    if (spec.kind === 'query' && op.matching) {
      out.push(upTo)
      if (op.matching.group) out.push(upTo)
    }
  })
  return out
}
