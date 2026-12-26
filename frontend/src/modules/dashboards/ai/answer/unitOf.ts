// The unit of what a query gives, worked out from the ending of the metric's name (or the store's unit for it) and
// followed through the calculation. It answers only where the unit is certain: '' means leave the panel as it is.
// The dashboard draft works out the same in Python; unitOf.cases.json holds the two to each other.

import type { LRParser } from '@lezer/lr'

import type { QueryStore } from '../../explore/completion'

import { readLogsQL } from './logsql'
import { all, kid, parserFor, readTree, unquote, type MetricMeta, type Node } from './tree'

export type { MetricMeta }

interface Value {
  // a panel unit, or '' where it cannot be told
  unit: string
  // the unit of what was measured: a rate of bytes is bytes per second, the quantile of its buckets bytes again
  of: string
  // names what a `_sum` and a `_count` (or one side of a ratio) have in common
  family?: string
  part?: 'sum' | 'count'
  // multiplied by 100, which a share reads as percent and nothing else does
  hundred?: boolean
  // a number written in the query
  constant?: number
  // a counter as its name says, with no unit of its own: its rate is operations per second
  total?: boolean
  // seconds spent per second, which counts cores: two of them share whatever their metrics
  cores?: boolean
}

const NONE: Value = { unit: '', of: '' }
// the units a value of which divided by another of the same is a share
const DIVIDES = ['bytes', 's', 'ms', 'binBps', 'short', 'none']
const SUFFIXES: [RegExp, string][] = [
  [/_bytes$/, 'bytes'], [/_seconds$/, 's'], [/_milliseconds$/, 'ms'], [/_ratio$/, 'percentunit'],
  [/_celsius$/, 'celsius'], [/_hertz$/, 'hertz'],
]
// a unit in the name that no panel unit stands for here: such a total is not a count of operations
const OTHER_UNIT = /_(joules|watts|volts|amperes|grams|meters|percent|minutes|hours|days|(?:micro|nano|pico)seconds|(?:kilo|mega|giga|tera)?bits|(?:kilo|mega|giga|tera|kibi|mebi|gibi)bytes|[kmg]i?b|usec|msec|nsec|ns|us|ms)$/
const META_UNITS: Record<string, string> = { bytes: 'bytes', seconds: 's', milliseconds: 'ms', ratio: 'percentunit', celsius: 'celsius', hertz: 'hertz' }
// a time of day in seconds since 1970 reads as decades when drawn as a duration
const TIMESTAMP = /(?:^|_)(?:timestamp|created|mtime|node_time|(?:start|boot|expiry|expiration|last_[a-z_]*)_time)_seconds$/

function metric(name: string, meta: MetricMeta | undefined): Value {
  const part = /_(sum|count|bucket)$/.exec(name)?.[1]
  const core = name.replace(/_(total|sum|count|bucket)$/, '')
  if (TIMESTAMP.test(core)) return { unit: '', of: 'time' }
  const own = SUFFIXES.find(([re]) => re.test(core))?.[1] ?? META_UNITS[meta?.[name]?.unit || meta?.[core]?.unit || ''] ?? ''
  const unit = part === 'count' || part === 'bucket' ? 'short' : own
  return { unit, of: own, family: core, ...(part === 'sum' || part === 'count' ? { part } : {}), ...(!unit && /_total$/.test(name) && !OTHER_UNIT.test(core) && !meta?.[name]?.unit && !meta?.[core]?.unit ? { total: true } : {}) }
}

const same = (v: Value, unit: string): Value => ({ ...v, unit })
const perSecond = (v: Value): Value => {
  if (v.unit === 's') return { ...v, unit: 'short', cores: true }
  return same(v, v.unit === 'bytes' ? 'binBps' : v.total && !v.unit ? 'ops' : '')
}

/** How two values meet across a binary operator. */
function meet(op: string, a: Value, b: Value, bool: boolean): Value {
  if (/^(==|!=|>|<|>=|<=)$/.test(op)) {
    if (bool) return { unit: 'none', of: '' }
    return a.constant !== undefined ? b : a
  }
  if (op === 'and' || op === 'unless') return a
  if (op === '+' || op === '-') {
    if (op === '-' && a.of === 'time' && b.of === 'time') return { unit: 's', of: 's' }
    if (a.constant !== undefined) return b
    if (b.constant !== undefined) return a
    return a.unit && a.unit === b.unit && a.hundred === b.hundred ? a : NONE
  }
  if (op === 'or') return a.unit === b.unit && a.hundred === b.hundred ? a : NONE
  if (op === '*') {
    const [n, v] = a.constant !== undefined ? [a, b] : [b, a]
    if (n.constant === 1) return v
    return n.constant === 100 && !v.hundred ? { ...v, hundred: true } : NONE
  }
  if (op === '/') {
    if (b.constant !== undefined) return b.constant === 1 ? a : NONE
    if (a.constant !== undefined || b.hundred) return NONE
    const share: Value = { unit: 'percentunit', of: '', hundred: a.hundred }
    // the sum of what was measured over the number of times is its mean
    if (a.family && a.family === b.family && a.part === 'sum' && b.part === 'count') return { unit: a.of, of: a.of }
    if (a.unit !== b.unit) return NONE
    const oneFamily = !!a.family && a.family === b.family
    // two counts of different things are so many of one for each of the other, not a share
    if (a.unit === 'short' && !oneFamily && !(a.cores && b.cores)) return NONE
    if (DIVIDES.includes(a.unit)) return share
    // two counts of one metric, whatever it counts
    return (!a.unit || a.unit === 'ops') && oneFamily && a.part === b.part ? share : NONE
  }
  return NONE
}

const COUNTS = /^(count|count_values|count_over_time|count_present_over_time|changes|resets|histogram_count)$/
const KEEPS = /^(sum|avg|min|max|topk|bottomk|quantile|stddev|limitk|limit_ratio|abs|ceil|floor|round|clamp|clamp_min|clamp_max|sort|sort_desc|sort_by_label|sort_by_label_desc|label_replace|label_join|delta|idelta|increase|predict_linear|(avg|min|max|sum|last|first|quantile|stddev|mad)_over_time)$/

/** A function or an aggregation of one value. */
function apply(name: string, v: Value): Value {
  if (COUNTS.test(name)) return { unit: 'short', of: v.of, family: v.family, part: v.part }
  if (name === 'rate' || name === 'irate') return perSecond(v)
  if (name === 'deriv') return perSecond({ ...v, total: false })
  if (name === 'histogram_quantile' || name === 'histogram_sum' || name === 'histogram_avg') return { unit: v.of, of: v.of }
  if (name === 'histogram_fraction') return { unit: 'percentunit', of: '' }
  return KEEPS.test(name) ? { ...v, constant: undefined } : NONE
}

const constant = (text: string): Value => ({ unit: '', of: '', constant: Number(text.replace(/_/g, '')) })

function promql(q: string, n: Node, meta: MetricMeta | undefined): Value {
  const text = (k: Node) => q.slice(k.from, k.to)
  const walk = (k: Node) => promql(q, k, meta)
  switch (n.name) {
    case 'VectorSelector': {
      const id = kid(n, 'Identifier')
      let name = id ? text(id) : ''
      if (!name) {
        const by = all(n, /LabelMatcher$/).map((m) => /^__name__\s*=\s*(.*)$/s.exec(text(m))?.[1]).find(Boolean)
        name = by ? unquote(by) : ''
      }
      return name ? metric(name, meta) : NONE
    }
    case 'NumberDurationLiteral':
      return constant(text(n))
    case 'AggregateExpr':
    case 'FunctionCall': {
      const head = kid(n, n.name === 'AggregateExpr' ? 'AggregateOp' : 'FunctionIdentifier')
      const name = head ? text(head) : ''
      if (name === 'time') return { unit: '', of: 'time' }
      const args = kid(n, 'FunctionCallBody')?.kids ?? []
      const value = args.find((a) => !/^(NumberDurationLiteral|StringLiteral)$/.test(a.name))
      return value ? apply(name, walk(value)) : NONE
    }
    case 'BinaryExpr': {
      const sides = n.kids.filter((k) => !/Modifier/.test(k.name))
      if (sides.length < 3) return NONE
      const bool = n.kids.some((k) => k.name === 'BoolModifier')
      return meet(text(sides[1]), walk(sides[0]), walk(sides[sides.length - 1]), bool)
    }
    case 'UnaryExpr': {
      const v = walk(n.kids[n.kids.length - 1])
      return v.constant !== undefined && text(n).startsWith('-') ? { ...v, constant: -v.constant } : v
    }
    case 'ParenExpr':
    case 'MatrixSelector':
    case 'SubqueryExpr':
    case 'OffsetExpr':
    case 'StepInvariantExpr':
    case 'PromQL':
      return n.kids[0] ? walk(n.kids[0]) : NONE
    default:
      return NONE
  }
}

function logql(q: string, n: Node): Value {
  const text = (k: Node) => q.slice(k.from, k.to)
  switch (n.name) {
    case 'LiteralExpr':
      return constant(text(n))
    case 'RangeAggregationExpr': {
      const op = kid(n, 'RangeOp')
      const name = op ? text(op) : ''
      const selector = all(n, 'Selector')[0]
      const family = selector ? text(selector) : undefined
      if (name === 'count_over_time') return { unit: 'short', of: '', family }
      if (name === 'bytes_over_time') return { unit: 'bytes', of: 'bytes', family }
      if (name === 'bytes_rate') return { unit: 'binBps', of: 'bytes', family }
      if (name === 'rate') return all(n, 'Unwrap').length ? NONE : { unit: '', of: '', family }
      const conv = all(n, 'ConvOp')[0]
      const of = !conv ? '' : /^duration/.test(text(conv)) ? 's' : text(conv) === 'bytes' ? 'bytes' : ''
      return KEEPS.test(name) ? { unit: of, of } : NONE
    }
    case 'VectorAggregationExpr': {
      const op = kid(n, 'VectorOp')
      const value = kid(n, 'MetricExpr')
      return op && value ? apply(text(op), logql(q, value)) : NONE
    }
    case 'BinOpExpr': {
      const sides = n.kids.filter((k) => !/Modifier/.test(k.name))
      if (sides.length < 3) return NONE
      const bool = /\bbool\b/.test(q.slice(sides[1].to, sides[sides.length - 1].from))
      return meet(text(sides[1]), logql(q, sides[0]), logql(q, sides[sides.length - 1]), bool)
    }
    case 'LogExpr':
      return NONE
    default: {
      const inner = n.kids.filter((k) => /Expr$/.test(k.name))
      return inner.length === 1 ? logql(q, inner[0]) : NONE
    }
  }
}

function logsql(query: string): string {
  const q = readLogsQL(query)
  if (!q || !q.keepsStats || q.stats.length === 0) return ''
  const units = q.stats.map((s) => (/^(count|count_empty|count_uniq|count_uniq_hash)$/.test(s.name) ? 'short' : s.name === 'sum_len' ? 'bytes' : ''))
  return units.every((u) => u === units[0]) ? units[0] : ''
}

function traceql(query: string, root: Node): string {
  const op = all(root, 'MetricsOperation')[0]
  if (!op) return ''
  const call = query.slice(op.from, op.to)
  const name = call.slice(0, call.indexOf('(')).trim()
  if (name === 'count_over_time' || name === 'histogram_over_time') return 'short'
  return /^(min|max|avg|sum|quantile)_over_time$/.test(name) && /^\w+\(\s*(?:span:|trace:)?(?:trace)?duration\b/i.test(call) ? 's' : ''
}

/** The panel unit of a query's values ('' where it cannot be told). `meta` is what the store says of the metrics. */
export function unitOf(store: QueryStore, query: string, parser: LRParser | null, meta?: MetricMeta): string {
  if (store === 'victorialogs') return logsql(query)
  const root = readTree(store, query, parser)
  if (!root) return ''
  if (store === 'tempo') return traceql(query, root)
  const value = store === 'prometheus' ? promql(query, root, meta) : logql(query, root)
  if (!value.hundred) return value.unit
  return value.unit === 'percentunit' ? 'percent' : ''
}

export const readUnit = async (store: QueryStore, query: string, meta?: MetricMeta): Promise<string> =>
  unitOf(store, query, await parserFor(store), meta)
