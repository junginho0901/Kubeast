// What a query counts, in five boxes: what it reads, under which conditions, grouped by what, worked out how and over
// which window. Every word is a piece of the query as written; what cannot be told apart is handed back in `other`.

import type { LRParser } from '@lezer/lr'

import type { QueryStore } from '../../explore/completion'

import { readLogsQL } from './logsql'
import { all, kid, parserFor, readTree, unquote, type Node } from './tree'

export interface Calc {
  name: string
  args: string[]
}

export interface QueryParts {
  what: string[]
  conditions: string[]
  grouping: string[]
  calc: Calc[]
  window: string[]
  other: string[]
}

const TRACE_ID = /^\s*(?:[0-9a-f]{16}|[0-9a-f]{32})\s*$/i
// brackets and separators carry no meaning of their own once the pieces around them are read
const PUNCTUATION = /^[\s(){}[\],|]*$/

class Reader {
  readonly parts: QueryParts = { what: [], conditions: [], grouping: [], calc: [], window: [], other: [] }
  private readonly read: Uint8Array
  // two selectors or more: each is said with its own conditions, or nothing would tell whose a condition is
  multi = false
  // under an aggregation that collapses the series: a grouping here is not one of the result
  inner = false
  // under histogram_quantile, which takes `le` out of the result
  noLe = false
  // under a one-to-one on() or ignoring(): the labels the result keeps
  matched: ((label: string) => boolean) | null = null
  onMatched = false

  constructor(readonly query: string) {
    this.read = new Uint8Array(query.length)
  }

  text(n: Node): string {
    return this.query.slice(n.from, n.to)
  }

  mark(from: number, to: number) {
    this.read.fill(1, from, to)
  }

  put(box: 'what' | 'conditions' | 'grouping' | 'window', n: Node) {
    this.parts[box].push(this.text(n))
    this.mark(n.from, n.to)
  }

  taken(n: Node): boolean {
    return this.read[n.from] === 1
  }

  under(flag: 'inner' | 'noLe', on: boolean, walk: () => void) {
    const was = this[flag]
    this[flag] = was || on
    walk()
    this[flag] = was
  }

  calc(name: string, args: string[] = []) {
    this.parts.calc.push({ name, args })
  }

  /** What no box took, as written. */
  rest(): QueryParts {
    let start = -1
    for (let i = 0; i <= this.query.length; i++) {
      if (i < this.query.length && !this.read[i]) {
        if (start < 0) start = i
      } else if (start >= 0) {
        const piece = this.query.slice(start, i).trim()
        if (!PUNCTUATION.test(piece)) this.parts.other.push(piece)
        start = -1
      }
    }
    return this.parts
  }
}

// these keep the series they are given, so what is under them still shapes the result
const PICKS_SERIES = /^(topk|bottomk|limitk|limit_ratio|approx_topk|sort|sort_desc)$/

/**
 * `by (a, b)` as its labels; `without (a)` as the whole clause, or a person reads it as its opposite. Where the result
 * does not carry the grouping, the clause is handed back to be said with its calculation.
 */
function grouping(r: Reader, n: Node, inCalc: boolean): string[] {
  const without = !!kid(n, 'Without')
  const labels = without ? [] : all(n, /^(LabelName|Identifier|QuotedLabelName)$/)
  const left = labels.filter((l) => !(r.noLe && r.text(l) === 'le'))
  const kept = left.filter((l) => !r.matched || r.matched(unquote(r.text(l))))
  const clause = r.text(n)
  r.mark(n.from, n.to)
  // `without` under `on` leaves more labels than the result carries: said with its calculation, not as the grouping
  if (inCalc || (without && r.onMatched) || (labels.length > 0 && kept.length === 0)) return [clause]
  for (const word of without ? [clause] : kept.map((l) => r.text(l))) if (!r.parts.grouping.includes(word)) r.parts.grouping.push(word)
  return kept.length < left.length ? [clause] : []
}

/** A binary operator with the number beside it (`> 0.5`, `100 *`), or alone with how its sides are matched. */
function binary(r: Reader, n: Node, walk: (r: Reader, n: Node) => void) {
  const sides = n.kids.filter((k) => !/Modifier|^⚠/.test(k.name))
  const [left, op, right] = [sides[0], sides[1], sides[sides.length - 1]]
  if (!left || !op || !right || sides.length < 3) return n.kids.forEach((k) => walk(r, k))
  const modifier = n.kids.filter((k) => /Modifier/.test(k.name) && k.to > k.from).at(-1)
  const number = (s: Node) => /^[\s()]*[+-]?(?:[\d.eE+-]+|Inf|NaN)[\s()]*$/i.test(r.text(s))
  let from = op.from
  let to = modifier ? modifier.to : op.to
  if (number(right)) to = right.to
  if (number(left)) from = left.from
  // one-to-one matching keeps the labels of on() alone, or all but those of ignoring()
  const matching = modifier ? r.text(modifier) : ''
  const match = /group_(?:left|right)/i.test(matching) || /^(?:and|or|unless)$/.test(r.text(op)) ? null : /\b(on|ignoring)\s*\(([^)]*)\)/i.exec(matching)
  const [was, wasOn] = [r.matched, r.onMatched]
  if (match) {
    r.onMatched = wasOn || match[1].toLowerCase() === 'on'
    const listed = match[2].split(',').map((s) => unquote(s.trim()))
    r.matched = (label) => (was?.(label) ?? true) && listed.includes(label) === (match[1].toLowerCase() === 'on')
  }
  if (!number(left)) walk(r, left)
  // the right of `unless` only takes series away: it is part of the calculation, not of what is read
  if (r.text(op) === 'unless') {
    r.calc(r.query.slice(from, right.to))
    return r.mark(from, right.to)
  }
  r.calc(r.query.slice(from, to))
  r.mark(from, to)
  // the right of `and` only picks series of the left
  if (!number(right)) r.under('inner', r.text(op) === 'and', () => walk(r, right))
  r.matched = was
  r.onMatched = wasOn
}

const promql = (r: Reader, n: Node): void => {
  switch (n.name) {
    case 'VectorSelector': {
      if (r.multi) return r.put('what', n)
      const id = kid(n, 'Identifier') ?? kid(n, 'LabelMatchers')?.kids.find((k) => k.name === 'QuotedLabelName')
      if (id) r.put('what', id)
      for (const m of all(n, /LabelMatcher$/)) r.put(r.text(m).startsWith('__name__') ? 'what' : 'conditions', m)
      return
    }
    case 'DurationExpr':
    case 'OffsetDurationExpr':
      return r.put('window', n)
    case 'SubqueryExpr': {
      const [inner, ...durations] = n.kids
      promql(r, inner)
      if (durations.length) {
        const from = r.query.lastIndexOf('[', durations[0].from)
        r.put('window', { ...n, from })
      }
      return
    }
    case 'OffsetExpr':
    case 'StepInvariantExpr': {
      const [inner, ...rest] = n.kids
      promql(r, inner)
      if (rest.length) r.put('window', { ...n, from: rest[0].from })
      return
    }
    case 'AggregateExpr': {
      const op = kid(n, 'AggregateOp')
      const body = kid(n, 'FunctionCallBody')
      const by = kid(n, 'AggregateModifier')
      const picks = !!op && PICKS_SERIES.test(r.text(op))
      const clause = by ? grouping(r, by, r.inner || picks) : []
      if (op) {
        const extra = body ? body.kids.slice(0, -1) : []
        r.calc(r.text(op), [...extra.map((e) => r.text(e)), ...clause])
        r.mark(op.from, op.to)
        extra.forEach((e) => r.mark(e.from, e.to))
      }
      const value = body?.kids[body.kids.length - 1]
      if (value) r.under('inner', !picks, () => promql(r, value))
      return
    }
    case 'FunctionCall': {
      const fn = kid(n, 'FunctionIdentifier')
      const args = kid(n, 'FunctionCallBody')?.kids ?? []
      const literal = (a: Node) => /^(NumberDurationLiteral|StringLiteral)$/.test(a.name)
      if (fn) {
        r.calc(r.text(fn), args.filter(literal).map((a) => r.text(a)))
        r.mark(fn.from, fn.to)
      }
      // scalar() and absent() give a value of no labels of what is in them
      r.under('inner', !!fn && /^(scalar|absent|absent_over_time)$/.test(r.text(fn)), () => r.under('noLe', !!fn && r.text(fn) === 'histogram_quantile', () => {
        for (const a of args) {
          if (literal(a)) r.mark(a.from, a.to)
          else promql(r, a)
        }
      }))
      return
    }
    case 'BinaryExpr':
      return binary(r, n, promql)
    case 'UnaryExpr': {
      const sign = kid(n, 'UnaryOp')
      if (sign) {
        r.calc(r.text(sign))
        r.mark(sign.from, sign.to)
      }
      n.kids.filter((k) => k !== sign).forEach((k) => promql(r, k))
      return
    }
    default:
      n.kids.forEach((k) => promql(r, k))
  }
}

/** The topmost nodes of the name: a filter inside a filter is one condition. */
const outermost = (n: Node, name: RegExp): Node[] => (name.test(n.name) ? [n] : n.kids.flatMap((k) => outermost(k, name)))

const logql = (r: Reader, n: Node): void => {
  if (r.multi && (n.name === 'LogRangeExpr' || n.name === 'LogExpr')) {
    const own = [...outermost(n, /^Selector$/), ...outermost(n, /^(LineFilter|LabelFilter)$/)]
    r.parts.what.push(own.map((k) => r.text(k)).join(' '))
    own.forEach((k) => r.mark(k.from, k.to))
  }
  switch (n.name) {
    case 'Selector':
      return r.taken(n) ? undefined : r.put('what', n)
    case 'LineFilter':
    case 'LabelFilter':
      return r.taken(n) ? undefined : r.put('conditions', n)
    case 'Range':
      return r.put('window', { ...n, from: n.from + 1, to: n.to - 1 })
    case 'OffsetExpr':
      return r.put('window', n)
    case 'LabelParser':
    case 'LogfmtParser':
    case 'LogfmtExpressionParser':
    case 'JsonExpressionParser':
    case 'LineFormatExpr':
    case 'LabelFormatExpr':
    case 'DropLabelsExpr':
    case 'KeepLabelsExpr':
    case 'DecolorizeExpr':
      r.calc(r.text(n))
      return r.mark(n.from, n.to)
    case 'UnwrapExpr': {
      const inner = kid(n, 'UnwrapExpr')
      if (inner) return n.kids.forEach((k) => logql(r, k))
      const from = r.query.indexOf('unwrap', n.from)
      r.calc(r.query.slice(from, n.to))
      return r.mark(n.from, n.to)
    }
    case 'VectorAggregationExpr':
    case 'RangeAggregationExpr': {
      const op = n.kids.find((k) => k.name === 'VectorOp' || k.name === 'RangeOp')
      const numbers = n.kids.filter((k) => k.name === 'Number')
      const by = kid(n, 'Grouping')
      const picks = !!op && PICKS_SERIES.test(r.text(op))
      const clause = by ? grouping(r, by, r.inner || picks) : []
      if (op) {
        r.calc(r.text(op), [...numbers.map((k) => r.text(k)), ...clause])
        r.mark(op.from, op.to)
      }
      numbers.forEach((k) => r.mark(k.from, k.to))
      const rest = n.kids.filter((k) => k !== op && k !== by && !numbers.includes(k))
      r.under('inner', n.name === 'VectorAggregationExpr' && !picks, () => rest.forEach((k) => logql(r, k)))
      return
    }
    case 'BinOpExpr':
      return binary(r, n, logql)
    default:
      n.kids.forEach((k) => logql(r, k))
  }
}

const traceql = (r: Reader, n: Node): void => {
  switch (n.name) {
    case 'SpansetFilter':
      if (r.multi) return r.put('what', n)
      n.kids.forEach((k) => condition(r, k))
      return
    case 'ScalarFilter':
      r.calc(r.text(n))
      return r.mark(n.from, n.to)
    case 'GroupOperation': {
      for (const f of n.kids.filter((k) => k.name === 'FieldExpression')) r.put('grouping', f)
      r.mark(n.from, n.to)
      return
    }
    default: {
      // `{…} && {…}`: how the two span sets are put together
      if (n.name === 'And' || n.name === 'Or') {
        r.calc(r.text(n))
        return r.mark(n.from, n.to)
      }
      if (n.name === 'MetricsOperation') {
        const groups = all(n, 'GroupOperation')
        groups.forEach((g) => traceql(r, g))
        const open = r.query.indexOf('(', n.from)
        const close = r.query.indexOf(')', open)
        if (open < 0 || close < 0 || open >= n.to) return
        const args = r.query.slice(open + 1, close).trim()
        r.calc(r.query.slice(n.from, open).trim(), args ? [args] : [])
        return r.mark(n.from, close + 1)
      }
      n.kids.forEach((k) => traceql(r, k))
    }
  }
}

/** Conditions joined by `&&` are one each; anything joined by `||` stays whole. */
function condition(r: Reader, n: Node) {
  const and = kid(n, 'And')
  const inner = n.kids.filter((k) => k.name === 'FieldExpression')
  if (and && inner.length === 2) {
    r.mark(and.from, and.to)
    inner.forEach((k) => condition(r, k))
  } else if (n.name === 'FieldExpression') r.put('conditions', n)
}

function logsqlParts(query: string): QueryParts | null {
  const q = readLogsQL(query)
  if (!q) return null
  return {
    what: q.stream,
    conditions: q.filters,
    grouping: q.by,
    calc: q.stats.map((s) => ({ name: s.name, args: s.args ? [s.args] : [] })),
    window: q.time,
    other: q.other,
  }
}

/** The five boxes of a query, or null where it could not be read (no parser loaded, a syntax error, blank, too long). */
export function partsOf(store: QueryStore, query: string, parser: LRParser | null): QueryParts | null {
  if (store === 'victorialogs') return logsqlParts(query)
  // a trace store also takes a trace's id alone
  if (store === 'tempo' && TRACE_ID.test(query)) return { what: [query.trim()], conditions: [], grouping: [], calc: [], window: [], other: [] }
  const root = readTree(store, query, parser)
  if (!root) return null
  const r = new Reader(query)
  const selectors = store === 'tempo' ? outermost(root, /^(SpansetFilter|MetricsOperation)$/).filter((n) => n.name === 'SpansetFilter') : all(root, store === 'loki' ? 'Selector' : 'VectorSelector')
  r.multi = selectors.length > 1
  const walk = store === 'prometheus' ? promql : store === 'loki' ? logql : traceql
  walk(r, root)
  return r.rest()
}

export const readParts = async (store: QueryStore, query: string): Promise<QueryParts | null> => partsOf(store, query, await parserFor(store))
