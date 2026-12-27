// What is wrong with an answer that did come back: rules of the query languages applied to the query's text, what the
// store says of its metrics and the result already read. Nothing is read from a store here and nothing is refused.
// A correct query called wrong is worse than a mistake missed, so every rule stays quiet where it cannot tell, and a
// query that could not be read is said to be unchecked.

import type { LRParser } from '@lezer/lr'

import type { QueryStore } from '../../explore/completion'
import { metricKind } from '../../edit/builder/hints'
import { allValuesEmpty } from '../../panels/emptyReason'
import type { PanelResult } from '../../panels/common'
import type { Frame } from '../../queries'

import { blankComments } from '../../logsql'

import { readLogsQL, type Span } from './logsql'
import { all, kid, parserFor, readTree, seconds, unquote, type MetricMeta, type Node } from './tree'

export type CheckCode =
  | 'groupLabelMissing' | 'counterRaw' | 'rateOnGauge' | 'rateMaybeNotCounter' | 'quantileNeedsLe'
  | 'quantileNeedsBucket' | 'quantileAveraged' | 'allNotNumbers' | 'windowShorterThanStep' | 'logsTruncated' | 'counterInFunction' | 'rateOfSum'

export type Fix =
  // the query as the code corrects it: write it in the box
  | { id: 'rate' | 'increase' | 'raw' | 'byLe' | 'windowToStep'; query: string }
  // the person picks another grouping label (read the names then), and withLabel writes it
  | { id: 'pickLabel'; places: Span[] }
  // nothing the code can write: hand it to the AI
  | { id: 'aiFix' }

export interface Finding {
  // dashboards.aiChecks.<code>, with the params
  code: CheckCode
  params: Record<string, string | number>
  fixes: Fix[]
}

export interface CheckResult {
  findings: Finding[]
  // the query could not be read, so only what the result itself shows was looked at (dashboards.aiChecks.unchecked)
  unchecked: boolean
}

export interface CheckInput {
  store: QueryStore
  query: string
  // the series read for this query; absent when it was not run or did not give series
  frames?: Pick<Frame, 'labels' | 'values' | 'text' | 'histograms'>[]
  // seconds between the points that were asked for; absent for an instant read
  stepSeconds?: number
  // metric name to what the store says of it (a histogram's and a summary's under their root name)
  meta?: MetricMeta
  // the store's own remarks on the read (Prometheus' `infos`)
  infos?: string[]
  // of a query that read log lines
  logs?: { count: number; truncated: boolean }
}

interface Edit {
  from: number
  to: number
  text: string
}

// edits that share a place are applied in the order given, so the later ones are written first
const edited = (query: string, edits: Edit[]): string =>
  edits.map((e, i) => ({ ...e, i })).sort((a, b) => b.from - a.from || b.i - a.i)
    .reduce((q, e) => q.slice(0, e.from) + e.text + q.slice(e.to), query)

/** The query with another label in every place that names the missing one; a place written in quotes stays in them. */
export const withLabel = (query: string, fix: { places: Span[] }, label: string): string =>
  edited(query, fix.places.map((p) => ({ ...p, text: /^["'`]/.test(query.slice(p.from, p.to)) ? JSON.stringify(label) : label })))

const duration = (s: number): string => (s % 3600 === 0 ? `${s / 3600}h` : s % 60 === 0 ? `${s / 60}m` : `${s}s`)

// --- PromQL and LogQL trees ------------------------------------------------------------------------------------------

interface Label {
  name: string
  from: number
  to: number
}

const PICKS_SERIES = /^(topk|bottomk|limitk|limit_ratio)$/
const LITERAL = /^(NumberDurationLiteral|StringLiteral|Number)$/

class Tree {
  constructor(readonly query: string) {}

  text(n: Node | undefined): string {
    return n ? this.query.slice(n.from, n.to) : ''
  }

  opName(n: Node): string {
    return this.text(n.kids.find((k) => /^(AggregateOp|FunctionIdentifier|VectorOp|RangeOp)$/.test(k.name)))
  }

  args(n: Node): Node[] {
    return kid(n, 'FunctionCallBody')?.kids ?? []
  }

  name(selector: Node): string {
    const id = kid(selector, 'Identifier')
    if (id) return this.text(id)
    for (const m of all(selector, /LabelMatcher$/)) {
      const named = /^__name__\s*=\s*(["'`].*["'`])$/s.exec(this.text(m))
      if (named) return unquote(named[1])
    }
    return ''
  }

  private sides(n: Node): [Node, string, Node] | null {
    const s = n.kids.filter((k) => !/Modifier/.test(k.name))
    return s.length < 3 ? null : [s[0], this.text(s[1]), s[s.length - 1]]
  }

  private constant(n: Node): boolean {
    return /^[\s()+-]*(?:[\d._eE+-]+|Inf|NaN)[\s()]*$/i.test(this.text(n))
  }

  /** The labels of the last grouping the answer's series still carry; empty where there is none or it cannot be told. */
  grouping(n: Node): Label[] {
    switch (n.name) {
      case 'AggregateExpr':
      case 'VectorAggregationExpr': {
        const value = n.name === 'AggregateExpr' ? this.args(n).at(-1) : kid(n, 'MetricExpr')
        if (PICKS_SERIES.test(this.opName(n))) return value ? this.grouping(value) : []
        const by = kid(n, 'AggregateModifier') ?? kid(n, 'Grouping')
        return by && !kid(by, 'Without') ? this.labels(by) : []
      }
      case 'RangeAggregationExpr': {
        const by = kid(n, 'Grouping')
        return by && !kid(by, 'Without') ? this.labels(by) : []
      }
      case 'FunctionCall': {
        const name = this.opName(n)
        if (/^(label_replace|label_join|absent|absent_over_time|vector|scalar)$/.test(name)) return []
        const value = this.args(n).find((a) => !LITERAL.test(a.name))
        const inner = value ? this.grouping(value) : []
        return name === 'histogram_quantile' ? inner.filter((l) => l.name !== 'le') : inner
      }
      case 'BinaryExpr':
      case 'BinOpExpr': {
        const s = this.sides(n)
        if (!s) return []
        const [left, op, right] = s
        const matching = blankComments(this.query.slice(left.to, right.from))
        if (op === 'or' || /group_(left|right)/.test(matching)) return []
        if (this.constant(right) || op === 'and' || op === 'unless') return this.grouping(left)
        if (this.constant(left)) return this.grouping(right)
        const a = this.grouping(left)
        const b = this.grouping(right).map((l) => l.name)
        if (a.length !== b.length || !a.every((l) => b.includes(l.name))) return []
        // one-to-one matching: the result has the labels of on() alone, or all but those of ignoring()
        const match = /\b(on|ignoring)\s*\(([^)]*)\)/i.exec(matching)
        if (!match) return a
        const listed = match[2].split(',').map((s) => unquote(s.trim()))
        return a.filter((l) => listed.includes(l.name) === (match[1].toLowerCase() === 'on'))
      }
      case 'UnaryExpr':
        return this.grouping(n.kids[n.kids.length - 1])
      case 'PromQL':
      case 'ParenExpr':
      case 'OffsetExpr':
      case 'SubqueryExpr':
      case 'StepInvariantExpr':
        return n.kids[0] ? this.grouping(n.kids[0]) : []
      case 'LogQL':
      case 'Expr':
      case 'MetricExpr': {
        const inner = n.kids.find((k) => /Expr$/.test(k.name))
        return inner ? this.grouping(inner) : []
      }
      default:
        return []
    }
  }

  /** Every place a `by`, `on` or `group_left` list names the label: those change together or the query breaks. */
  namedIn(root: Node, name: string): Span[] {
    return all(root, /^(AggregateModifier|Grouping|MatchingModifierClause|BinOpModifier)$/)
      .flatMap((clause) => this.labels(clause).filter((l) => !/\b(without|ignoring)\s*\([^)]*$/i.test(blankComments(this.query.slice(clause.from, l.from)))))
      .filter((l) => l.name === name)
      .map(({ from, to }) => ({ from, to }))
  }

  private labels(by: Node): Label[] {
    return all(by, /^(LabelName|Identifier|QuotedLabelName)$/).map((l) => ({ name: unquote(this.text(l)), from: l.from, to: l.to }))
  }
}

/** Every node with the chain above it, outermost first. */
function visit(n: Node, above: Node[], fn: (n: Node, above: Node[]) => void) {
  fn(n, above)
  above.push(n)
  for (const k of n.kids) visit(k, above, fn)
  above.pop()
}

const NOT_COUNTER_TYPES = /^(gauge|summary|histogram|gaugehistogram|info|stateset)$/

/**
 * The type of the metric a `_bucket`, `_count` or `_sum` series is of, '' for any other name: the server gives a histogram's
 * type to the series itself, else it is under the name without the ending.
 */
function familyType(name: string, meta: MetricMeta | undefined): string {
  if (!/_(bucket|count|sum)$/.test(name)) return ''
  const own = meta?.[name]?.type?.toLowerCase() ?? ''
  return /histogram$/.test(own) ? own : meta?.[name.replace(/_(bucket|count|sum)$/, '')]?.type?.toLowerCase() ?? ''
}

/** Whether the metric is a counter: by the store's type, and by `_total` and `_bucket` alone where it has none. */
function isCounter(name: string, meta: MetricMeta | undefined): boolean {
  const type = meta?.[name]?.type?.toLowerCase() ?? ''
  const root = familyType(name, meta)
  if (type === 'counter') return true
  if (/_bucket$/.test(name)) return root !== 'gaugehistogram' && type !== 'gauge'
  if (type !== root && NOT_COUNTER_TYPES.test(type)) return false
  if (/_(count|sum)$/.test(name) && /^(histogram|summary)$/.test(root)) return true
  return /_total$/.test(name)
}

/** Whether the value of the raw selector is used for something that needs no rate of it. */
function rawIsMeant(t: Tree, n: Node, above: Node[]): boolean {
  return above.some((a, i) => {
    if (a.name === 'MatrixSelector' || a.name === 'SubqueryExpr') return true
    if (a.name === 'AggregateExpr') return /^(count|group|count_values)$/.test(t.opName(a))
    if (a.name === 'FunctionCall') return /^(absent|timestamp)$/.test(t.opName(a))
    if (a.name === 'BinaryExpr') {
      const sides = a.kids.filter((k) => !/Modifier/.test(k.name))
      const op = t.text(sides[1])
      const below = above[i + 1] ?? n
      // the right of `and`/`unless` only picks series, and a difference of two totals is itself an increase
      if ((op === 'and' || op === 'unless') && below === sides[sides.length - 1]) return true
      return op === '-' && all(sides[0], 'VectorSelector').length > 0 && all(sides[sides.length - 1], 'VectorSelector').length > 0
    }
    return false
  })
}

function promqlChecks(input: CheckInput, root: Node, out: Finding[]) {
  const t = new Tree(input.query)
  const { meta, query } = input
  const typeOf = (name: string) => meta?.[name]?.type
  const finite = !!input.frames?.some((f) => f.values.some((v) => Number.isFinite(v)) || f.histograms?.length)
  const window = duration(Math.max(300, Math.ceil(input.stepSeconds ?? 0)))

  const raw: { name: string; node: Node; end: number }[] = []
  const gaugeRates: { name: string; call: Node; text: string }[] = []
  const rateCalls: { name: string; call: Node; text: string }[] = []
  const inFunctions: { name: string; fn: string; head: Node }[] = []
  const sums: (Edit & { metric: string; fn: string })[] = []
  const open = (n: Node): Node => (n.name === 'ParenExpr' && n.kids[0] ? open(n.kids[0]) : n)
  visit(root, [], (n, above) => {
    if (n.name === 'VectorSelector') {
      const name = t.name(n)
      if (!name || !isCounter(name, meta) || rawIsMeant(t, n, above)) return
      let end = n.to
      for (let i = above.length - 1; i >= 0 && /^(OffsetExpr|StepInvariantExpr)$/.test(above[i].name); i--) end = above[i].to
      raw.push({ name, node: n, end })
    }
    if (n.name !== 'FunctionCall') return
    const fn = t.opName(n)
    let under: Node | undefined = t.args(n)[0]
    // the offset and `@` of the subquery: the rate of the counter takes them over
    let times = ''
    while (under && /^(OffsetExpr|StepInvariantExpr|ParenExpr)$/.test(under.name) && under.kids[0]) {
      if (under.name !== 'ParenExpr') times = query.slice(under.kids[0].to, under.to) + times
      under = under.kids[0]
    }
    if (/^(rate|irate|increase)$/.test(fn) && under?.name === 'SubqueryExpr') {
      // the series added up first: one of them starting from zero again reads as the whole sum doing so
      const [value, range] = [open(under.kids[0]), /\[\s*([^:\]]+?)\s*:/.exec(blankComments(query.slice(under.kids[0].to, under.to)))?.[1]]
      const counter = value.name === 'AggregateExpr' && t.opName(value) === 'sum' ? open(t.args(value).at(-1) as Node) : null
      const name = counter?.name === 'VectorSelector' ? t.name(counter) : ''
      if (counter && name && isCounter(name, meta)) sums.push({ metric: name, fn, from: n.from, to: n.to, text: range ? query.slice(value.from, counter.from) + `${fn}(${t.text(counter)}[${range}]${times})` + query.slice(counter.to, value.to) : '' })
    }
    if (/^(rate|irate|increase)$/.test(fn)) {
      let arg = t.args(n)[0]
      const offset = arg?.name === 'OffsetExpr' ? arg : undefined
      if (offset) arg = offset.kids[0]
      const selector = arg?.name === 'MatrixSelector' ? kid(arg, 'VectorSelector') : undefined
      if (!selector) return
      const name = t.name(selector)
      const call = { name, call: n, text: t.text(selector) + (offset ? query.slice(arg.to, offset.to) : '') }
      rateCalls.push(call)
      // a `_total` the store types as a gauge: one of the two is wrong, and which cannot be told here
      if (name && !/_total$/.test(name) && metricKind(name, typeOf(name)) === 'gauge') gaugeRates.push(call)
    }
    if (/^(delta|idelta|sum_over_time|avg_over_time)$/.test(fn)) {
      // only where the series themselves are the argument: a subquery's values may be rates already
      let arg = t.args(n)[0]
      while (/^(OffsetExpr|StepInvariantExpr|ParenExpr)$/.test(arg?.name ?? '')) arg = arg!.kids[0]
      const selector = arg?.name === 'MatrixSelector' ? kid(arg, 'VectorSelector') : undefined
      const name = selector ? t.name(selector) : ''
      if (name && isCounter(name, meta)) inFunctions.push({ name, fn, head: kid(n, 'FunctionIdentifier')! })
    }
    if (fn === 'histogram_quantile') quantile(t, input, n, finite, out)
  })

  if (raw.length > 0) {
    const wrap = (fn: 'rate' | 'increase') => edited(query, raw.flatMap((r) => [
      { from: r.node.from, to: r.node.from, text: `${fn}(` },
      // without an offset the two share one place, and the range comes first
      { from: r.node.to, to: r.node.to, text: `[${window}]` },
      { from: r.end, to: r.end, text: ')' },
    ]))
    out.push({ code: 'counterRaw', params: { metric: raw[0].name }, fixes: [{ id: 'rate', query: wrap('rate') }, { id: 'increase', query: wrap('increase') }] })
  }

  if (inFunctions.length > 0) {
    const call = (to: 'rate' | 'increase') => edited(query, inFunctions.map((c) => ({ from: c.head.from, to: c.head.to, text: to })))
    out.push({ code: 'counterInFunction', params: { metric: inFunctions[0].name, fn: inFunctions[0].fn }, fixes: [{ id: 'rate', query: call('rate') }, { id: 'increase', query: call('increase') }] })
  }

  if (sums.length > 0) {
    out.push({ code: 'rateOfSum', params: { metric: sums[0].metric, fn: sums[0].fn }, fixes: sums.every((s) => s.text) ? [{ id: sums[0].fn === 'increase' ? 'increase' : 'rate', query: edited(query, sums) }] : [{ id: 'aiFix' }] })
  }

  const asRaw = (calls: typeof gaugeRates): Fix => ({ id: 'raw', query: edited(query, calls.map((c) => ({ from: c.call.from, to: c.call.to, text: c.text }))) })
  if (gaugeRates.length > 0) out.push({ code: 'rateOnGauge', params: { metric: gaugeRates[0].name }, fixes: [asRaw(gaugeRates)] })
  else {
    for (const info of input.infos ?? []) {
      // Prometheus' own remark, which goes by the name alone: not repeated where the store gave the metric a type
      const name = /might not be a counter[^"]*"([^"]+)"/.exec(info)?.[1]
      if (!name || typeOf(name)) continue
      const calls = rateCalls.filter((c) => c.name === name)
      if (calls.length === 0) continue
      out.push({ code: 'rateMaybeNotCounter', params: { metric: name }, fixes: [asRaw(calls)] })
      break
    }
  }

  const averaged = [...all(root, 'AggregateExpr').filter((n) => t.opName(n) === 'avg'), ...all(root, 'FunctionCall').filter((n) => t.opName(n) === 'avg_over_time')]
  // a summary's quantile selected and averaged: only the series themselves, not what was counted or rated of them
  const summaryQuantile = (n: Node) => {
    let value = n.name === 'AggregateExpr' ? t.args(n).at(-1) : t.args(n)[0]
    while (value && /^(ParenExpr|OffsetExpr|StepInvariantExpr|MatrixSelector|SubqueryExpr)$/.test(value.name)) value = value.kids[0]
    return value?.name === 'VectorSelector' && all(value, /LabelMatcher$/).some((m) => /^quantile\s*(=~|=(?!~))/.test(t.text(m)))
  }
  if (averaged.some((n) => summaryQuantile(n) || all(n, 'FunctionCall').some((c) => c !== n && t.opName(c) === 'histogram_quantile'))) {
    out.push({ code: 'quantileAveraged', params: {}, fixes: [] })
  }
}

function quantile(t: Tree, input: CheckInput, call: Node, finite: boolean, out: Finding[]) {
  // an answer with numbers in it contradicts both rules
  if (finite) return
  const value = t.args(call).at(-1)
  if (!value) return
  const names: string[] = []
  const drops = new Map<number, Edit>()
  visit(value, [], (n, above) => {
    if (n.name !== 'VectorSelector') return
    const name = t.name(n)
    names.push(name)
    if (!name.endsWith('_bucket')) return
    for (const a of above) {
      if (a.name !== 'AggregateExpr' || PICKS_SERIES.test(t.opName(a))) continue
      const modifier = kid(a, 'AggregateModifier')
      if (!modifier) {
        const op = kid(a, 'AggregateOp')!
        drops.set(a.from, { from: op.to, to: op.to, text: ' by (le) ' })
        continue
      }
      const list = kid(modifier, 'GroupingLabels')
      if (!list) continue
      const labels = all(list, 'LabelName').map((l) => t.text(l))
      const without = !!kid(modifier, 'Without')
      if (without !== labels.includes('le')) continue
      const next = without ? labels.filter((l) => l !== 'le') : [...labels, 'le']
      drops.set(a.from, { from: list.from, to: list.to, text: `(${next.join(', ')})` })
    }
  })
  if (drops.size > 0 && !out.some((f) => f.code === 'quantileNeedsLe')) {
    const query = edited(input.query, [...drops.values()]).replace(/by \(le\) {2,}/g, 'by (le) ')
    out.push({ code: 'quantileNeedsLe', params: {}, fixes: [{ id: 'byLe', query }] })
  }
  // a histogram without `_bucket` may be a native one and a name with a colon a recording rule of buckets
  const typeOf = (name: string) => input.meta?.[name]?.type ?? ''
  const plain = (name: string) => !!name && !name.endsWith('_bucket') && !name.includes(':')
    && (/^(gauge|counter|summary)$/i.test(typeOf(name)) || (/_(sum|count)$/.test(name) && /^(histogram|summary)$/.test(familyType(name, input.meta))))
  if (names.length > 0 && names.every(plain)) out.push({ code: 'quantileNeedsBucket', params: { metric: names[0] }, fixes: [] })
}

/** Ranges narrower than the space between the points: the samples in between are never read. */
function windowCheck(input: CheckInput, root: Node, out: Finding[]) {
  const step = input.stepSeconds
  if (!step) return
  const short: Node[] = []
  visit(root, [], (n, above) => {
    const holder = n.name === 'DurationExpr' && above.at(-1)?.name === 'MatrixSelector' && !above.some((a) => a.name === 'SubqueryExpr')
    const logRange = n.name === 'Duration' && above.at(-1)?.name === 'Range'
    if (!holder && !logRange) return
    const s = seconds(input.query.slice(n.from, n.to))
    if (s !== null && s < step) short.push(n)
  })
  if (short.length === 0) return
  const to = duration(Math.ceil(step))
  out.push({
    code: 'windowShorterThanStep',
    params: { window: input.query.slice(short[0].from, short[0].to), step: to },
    fixes: [{ id: 'windowToStep', query: edited(input.query, short.map((n) => ({ from: n.from, to: n.to, text: to }))) }],
  })
}

// --- the grouping -----------------------------------------------------------------------------------------------------

const bare = (label: string) => label.replace(/^(?:resource|span)?\./, '')

function missingLabel(input: CheckInput, labels: Label[], out: Finding[], places: (name: string) => Span[] = (name) => labels.filter((l) => l.name === name).map(({ from, to }) => ({ from, to }))) {
  const frames = input.frames ?? []
  if (frames.length === 0) return
  const missing = labels.find((l) => l.name !== '__name__' && !l.name.includes(':') && !frames.some((f) =>
    Object.entries(f.labels).some(([k, v]) => v !== '' && v !== 'nil' && bare(k) === bare(l.name))))
  if (missing) out.push({ code: 'groupLabelMissing', params: { label: missing.name }, fixes: [{ id: 'pickLabel', places: places(missing.name) }] })
}

function logsqlGrouping(query: string): Label[] | null {
  const q = readLogsQL(query)
  if (!q) return null
  if (!q.keepsStats) return []
  return q.by.map((name, i) => ({ name: unquote(name), ...q.byAt[i] }))
}

// --- all of them ------------------------------------------------------------------------------------------------------

export function checkAnswer(input: CheckInput, parser: LRParser | null): CheckResult {
  const out: Finding[] = []
  const { store, query } = input
  let unchecked = false
  if (store === 'victorialogs') {
    const labels = logsqlGrouping(query)
    if (labels) missingLabel(input, labels, out)
    else unchecked = true
  } else if (!(store === 'tempo' && /^\s*[0-9a-f]{16}(?:[0-9a-f]{16})?\s*$/i.test(query))) {
    const root = readTree(store, query, parser)
    if (!root) unchecked = true
    else if (store === 'tempo') {
      const by = all(root, 'MetricsOperation').flatMap((m) => all(m, 'GroupOperation')).at(-1)
      const labels = by?.kids.filter((k) => k.name === 'FieldExpression').map((k) => ({ name: query.slice(k.from, k.to), from: k.from, to: k.to })) ?? []
      missingLabel(input, labels, out)
    } else {
      const tree = new Tree(query)
      missingLabel(input, tree.grouping(root), out, (name) => tree.namedIn(root, name))
      if (store === 'prometheus') promqlChecks(input, root, out)
      windowCheck(input, root, out)
    }
  }
  if (allValuesEmpty({ frames: input.frames ?? [] } as unknown as PanelResult)) out.push({ code: 'allNotNumbers', params: {}, fixes: [{ id: 'aiFix' }] })
  if (input.logs?.truncated) out.push({ code: 'logsTruncated', params: { count: input.logs.count }, fixes: [] })
  return { findings: out, unchecked }
}

export const runChecks = async (input: CheckInput): Promise<CheckResult> => checkAnswer(input, await parserFor(input.store))
