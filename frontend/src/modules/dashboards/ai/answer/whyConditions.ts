// Which condition written in an empty query leaves it empty. The reads are handed in, each is counted against a cap, and
// a condition is blamed only by an answer that shows it: a read that fails throws, and what cannot be judged is not said
// to be the reason. Nothing here runs until the person asks why.

import type { LRParser } from '@lezer/lr'

import type { AdhocFilter } from '../../adhoc'
import { judged as readable, keeps, whyFilters, WHY_VALUES_SHOWN, type LabelRead } from '../../whyFilters'

import { readLogsQL } from './logsql'
import { all, kid, readTree, seconds, unquote, type Node } from './tree'

/** The most reads one press makes for the conditions of a query, by store. */
export const WHY_READS = { prometheus: 8, logs: 5, traces: 4 } as const

export interface ValueFix {
  value: string
  // the query with that one place changed
  query: string
}

export type ConditionWhy =
  // the store has no value of the label that the condition keeps
  | { kind: 'noValue'; condition: string; label: string; values: string[]; fixes: ValueFix[] }
  | { kind: 'labelMissing'; condition: string; label: string }
  // each condition matches something alone, not together
  | { kind: 'together' }
  // at the end of the range the selector reads no series
  | { kind: 'noSeries'; selector: string }
  // the conditions match; nothing is left after this step (at the end of the range)
  | { kind: 'step'; step: string }
  // log lines are there, and the filters after the stream selector leave none
  | { kind: 'filters'; filters: string[] }
  // without this one condition the search finds a trace
  | { kind: 'condition'; condition: string }
  // spans match the conditions; what follows them leaves nothing
  | { kind: 'calculation' }
  // the conditions match, and nothing more is claimed
  | { kind: 'match' }
  // no line of the range is picked, and no one condition can be said to be why
  | { kind: 'noLines' }
  // no line of the range has the label at all
  | { kind: 'noLabel'; condition: string; label: string }
  // the reads of one press are spent
  | { kind: 'limit' }
  // the query could not be judged
  | { kind: 'unknown' }

class Spent extends Error {}

/** A function that makes at most `max` of the reads handed to it. */
function budget(max: number) {
  let used = 0
  return <T>(read: () => Promise<T>): Promise<T> => {
    if (used >= max) return Promise.reject(new Spent())
    used++
    return read()
  }
}

async function capped(check: () => Promise<ConditionWhy>): Promise<ConditionWhy> {
  try {
    return await check()
  } catch (e) {
    if (e instanceof Spent) return { kind: 'limit' }
    throw e
  }
}

const quoted = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`
const asRegex = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

interface Matcher {
  label: string
  operator: string
  value: string
  from: number
  to: number
}

const MATCHER = /^\s*([A-Za-z_][\w.]*)\s*(=~|!~|!=|=)\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`)\s*$/s

const ESCAPES: Record<string, string> = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', '"': '"', "'": "'" }
const ESCAPE = /\\(?:x([0-9a-fA-F]{2})|([0-7]{3})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|([\s\S]))|[^\\]+/g

/** A quoted string as the store reads it (Go's escapes; `\x` and octal are bytes of UTF-8). Null where it cannot be read. */
function stringValue(written: string): string | null {
  if (written.startsWith('`')) return written.slice(1, -1)
  const bytes: number[] = []
  const text = new TextEncoder()
  const add = (s: string) => { for (const b of text.encode(s)) bytes.push(b) }
  for (const [piece, hex, octal, u, long, one] of unquote(written).matchAll(ESCAPE)) {
    if (hex ?? octal) {
      const byte = hex ? parseInt(hex, 16) : parseInt(octal, 8)
      if (byte > 255) return null
      bytes.push(byte)
    } else if (u ?? long) {
      const point = parseInt(u ?? long, 16)
      if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return null
      add(String.fromCodePoint(point))
    } else if (one !== undefined) {
      if (!Object.prototype.hasOwnProperty.call(ESCAPES, one)) return null
      add(ESCAPES[one])
    } else add(piece)
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes)) } catch { return null }
}

/** The label matchers among the nodes, their strings' escapes read; one whose string cannot be read is left out. */
function matchersOf(query: string, nodes: Node[]): Matcher[] {
  return nodes.flatMap((n) => {
    const m = MATCHER.exec(query.slice(n.from, n.to))
    if (!m) return []
    const value = stringValue(m[3])
    if (value === null) return []
    return [{ label: m[1], operator: m[2], value, from: n.from, to: n.to }]
  })
}

function fixesOf(query: string, m: Matcher, values: string[]): ValueFix[] {
  // another value in `!=` or `!~` would ask for the opposite of what was written
  if (m.operator.startsWith('!')) return []
  const regex = m.operator === '=~'
  return values.map((value) => ({ value, query: query.slice(0, m.from) + `${m.label}${regex ? '=~' : '='}${quoted(regex ? asRegex(value) : value)}` + query.slice(m.to) }))
}

function noValue(query: string, m: Matcher, values: string[]): ConditionWhy {
  const shown = values.slice(0, WHY_VALUES_SHOWN)
  return { kind: 'noValue', condition: query.slice(m.from, m.to), label: m.label, values: shown, fixes: fixesOf(query, m, shown) }
}

// --- how far back a query reads ------------------------------------------------------------------------------------------

export interface Reach {
  // the range windows a point of the panel reads over, nested ones added up, in seconds
  window: number
  // the windows and the offsets together: how long before the point the oldest sample read may be
  back: number
}

/** Null where it cannot be told: `@`, or a duration that is not read. */
export function reachOf(store: 'prometheus' | 'loki', query: string, parser: LRParser | null): Reach | null {
  if (store === 'loki') {
    const code = query.replace(/"(?:[^"\\]|\\.)*"|`[^`]*`/g, '""')
    const longest = (found: RegExpMatchArray[]) => found.reduce<number | null>((most, m) => {
      const s = seconds(m[1].trim())
      return most === null || s === null ? null : Math.max(most, s)
    }, 0)
    const window = longest([...code.matchAll(/\[([^\]]*)\]/g)])
    const offset = longest([...code.matchAll(/\boffset\s+-?([\w.]+)/gi)])
    return window === null || offset === null ? null : { window, back: window + offset }
  }
  const root = readTree(store, query, parser)
  if (!root) return null
  const walk = (n: Node): Reach | null => {
    if (n.name === 'StepInvariantExpr') return null
    let window = 0
    let offset = 0
    if (n.name === 'MatrixSelector' || n.name === 'SubqueryExpr') {
      const s = seconds(/\[\s*([^\]:]*?)\s*[\]:]/.exec(query.slice(n.kids[0].to, n.to))?.[1] ?? '')
      if (s === null) return null
      window = s
    } else if (n.name === 'OffsetExpr') {
      const m = /offset\s+(-)?\s*(\w+)/i.exec(query.slice(n.kids[0].to, n.to))
      const s = m ? seconds(m[2]) : null
      if (!m || s === null) return null
      // a negative offset reads later, and the label reads go up to now
      if (!m[1]) offset = s
    }
    const under: Reach = { window: 0, back: 0 }
    for (const k of n.kids) {
      const r = walk(k)
      if (!r) return null
      under.window = Math.max(under.window, r.window)
      under.back = Math.max(under.back, r.back)
    }
    return { window: window + under.window, back: window + offset + under.back }
  }
  return walk(root)
}

/** A window longer than the panel's range holds series and lines the range itself does not show: no condition is blamed by it. */
export const beyondRange = (reach: Reach | null, span: number | undefined): boolean => reach === null || (span !== undefined && reach.window > span)

// --- PromQL -------------------------------------------------------------------------------------------------------------

export interface MetricReads {
  // the length of the panel's range in seconds
  span?: number
  // `back`: how many seconds before the range the query reads
  labels: (label: string, selector: string, back: number) => Promise<LabelRead>
  // whether the query gives nothing at the end of the range; null where the store did not say
  empty: (query: string) => Promise<boolean | null>
}

interface Selector {
  node: Node
  // from the root down to the selector
  above: Node[]
}

/** The selectors without whose series the whole query is empty (not one side of `or`, not under `absent`). */
function required(query: string, n: Node, above: Node[] = [], out: Selector[] = []): Selector[] {
  if (n.name === 'VectorSelector') {
    out.push({ node: n, above })
    return out
  }
  const chain = [...above, n]
  if (n.name === 'FunctionCall') {
    const name = kid(n, 'FunctionIdentifier')
    if (name && /^(absent|absent_over_time|scalar|vector)$/.test(query.slice(name.from, name.to))) return out
  }
  if (n.name === 'BinaryExpr') {
    const sides = n.kids.filter((k) => !/Modifier/.test(k.name))
    const op = sides[1] ? query.slice(sides[1].from, sides[1].to) : ''
    if (op === 'or') return out
    required(query, sides[0], chain, out)
    if (op !== 'unless' && sides[2]) required(query, sides[sides.length - 1], chain, out)
    return out
  }
  for (const k of n.kids) required(query, k, chain, out)
  return out
}

const WRAPS = /^(OffsetExpr|StepInvariantExpr|MatrixSelector)$/
const inner = (n: Node): Node => (/^(ParenExpr|OffsetExpr|StepInvariantExpr)$/.test(n.name) && n.kids[0] ? inner(n.kids[0]) : n)
const STEPS = /^(FunctionCall|AggregateExpr|BinaryExpr|UnaryExpr)$/

/** The selector as it can be read on its own: with its range and offset, else it is not what the query reads. Under a subquery that is the subquery: its times are not the end of the range. */
function read(s: Selector): { node: Node; above: Node[] } {
  const subquery = s.above.findIndex((a) => a.name === 'SubqueryExpr')
  let i = subquery < 0 ? s.above.length : subquery
  let node = subquery < 0 ? s.node : s.above[subquery]
  while (i > 0 && WRAPS.test(s.above[i - 1].name)) node = s.above[--i]
  return { node, above: s.above.slice(0, i) }
}

export async function whyMetric(query: string, parser: LRParser | null, reads: MetricReads): Promise<ConditionWhy> {
  const root = readTree('prometheus', query, parser)
  if (!root) return { kind: 'unknown' }
  // `@ start()` and `@ end()` are the ends of a range: an instant read gives them another meaning
  if (all(root, 'StepInvariantExpr').some((n) => /@\s*(start|end)\s*\(/.test(query.slice(n.from, n.to)))) return { kind: 'unknown' }
  const selectors = required(query, root)
  if (selectors.length === 0) return { kind: 'unknown' }
  const count = budget(WHY_READS.prometheus)
  const text = (n: Node) => query.slice(n.from, n.to)
  const reach = reachOf('prometheus', query, parser)
  const asked = new Map<string, Promise<LabelRead>>()
  const labels = (label: string, selector: string) => {
    const key = JSON.stringify([label, selector])
    const read = asked.get(key) ?? count(() => reads.labels(label, selector, reach?.back ?? 0))
    asked.set(key, read)
    return read
  }
  return capped(async () => {
    for (const s of beyondRange(reach, reads.span) ? [] : selectors) {
      const id = kid(s.node, 'Identifier')
      // the label reads know nothing of `offset` or `@`
      if (!id || s.above.some((a) => a.name === 'OffsetExpr' || a.name === 'StepInvariantExpr')) continue
      const matchers = matchersOf(query, all(s.node, /LabelMatcher$/)).filter((m) => m.label !== '__name__')
      if (matchers.length === 0) continue
      const filters: AdhocFilter[] = matchers.map((m) => ({ key: m.label, operator: m.operator, value: m.value }))
      const why = await whyFilters(text(id), filters, labels)
      if (why.kind === 'together') return why
      if (why.kind === 'none') continue
      const under = matchers.filter((x) => x.label === why.key)
      const filterOf = (x: Matcher) => ({ key: x.label, operator: x.operator, value: x.value })
      // of a label the metric lacks, a condition that passes without it is not the reason
      const m = (why.kind === 'noMatch'
        ? under.find((x) => x.operator === why.filter.operator && x.value === why.filter.value)
        : under.find((x) => !keeps(filterOf(x), '')) ?? under.find((x) => !readable(filterOf(x)))) as Matcher
      return why.kind === 'labelMissing' ? { kind: 'labelMissing', condition: query.slice(m.from, m.to), label: m.label } : noValue(query, m, why.values)
    }
    const asks = new Set<string>()
    for (const s of selectors) {
      const node = read(s).node
      // counted, so the store answers one number and not every series; a range is counted by what is in it
      const asked = all(node, /^(MatrixSelector|SubqueryExpr)$/).length > 0 ? `count(present_over_time(${text(node)}))` : `count(${text(node)})`
      // two selectors under one subquery are one read
      if (asks.has(asked)) continue
      asks.add(asked)
      const gone = await count(() => reads.empty(asked))
      if (gone === null) return { kind: 'unknown' }
      // a subquery of more than a selector can be empty for its own comparison: that is not a metric with no series
      if (gone) return inner(node).name === 'SubqueryExpr' && inner(inner(node).kids[0]).name !== 'VectorSelector' ? { kind: 'unknown' } : { kind: 'noSeries', selector: text(node) }
    }
    // up the first selector's own chain, one step at a time
    const first = read(selectors[0])
    let below = first.node
    for (let i = first.above.length - 1; i >= 0; i--) {
      const node = first.above[i]
      if (STEPS.test(node.name)) {
        const gone = await count(() => reads.empty(`count(${text(node)})`))
        if (gone === null) return { kind: 'unknown' }
        if (gone) {
          const sides = node.kids.filter((k) => !/Modifier/.test(k.name))
          // `> 0.5` rather than the whole query again
          const step = node.name === 'BinaryExpr' && sides[0] === below ? query.slice(sides[1].from, node.to) : text(node)
          return { kind: 'step', step }
        }
      }
      below = node
    }
    return { kind: 'match' }
  })
}

// --- LogQL and LogsQL ---------------------------------------------------------------------------------------------------

export interface LogReads {
  // the length of the panel's range in seconds
  span?: number
  // `back`: how many seconds before the range the query reads
  // whether the range holds a line of the query; null where the store did not say
  line: (query: string, back: number) => Promise<boolean | null>
  values: (label: string, back: number) => Promise<LabelRead>
  // the label names of the range (Loki only)
  names?: (back: number) => Promise<LabelRead>
}

interface Condition {
  matcher: Matcher
  // a LogsQL word filter on a field: any value holding the word may match it
  holds?: boolean
}

interface LogQuery {
  // the log query with every filter, and the one with the stream conditions alone
  full: string
  stream: string
  filters: string[]
  conditions: Condition[]
  // the stream selector is not an AND of the conditions (`or`, a negation)
  unsplit?: boolean
}

function logql(query: string, parser: LRParser | null): LogQuery | null {
  const root = readTree('loki', query, parser)
  if (!root) return null
  const selectors = all(root, 'Selector')
  if (selectors.length !== 1) return null
  const text = (n: Node) => query.slice(n.from, n.to)
  const stream = text(selectors[0])
  const outer = (n: Node, name: string): Node[] => (n.name === name ? [n] : n.kids.flatMap((k) => outer(k, name)))
  const filters = [...outer(root, 'LineFilter'), ...outer(root, 'LabelFilter')].map(text)
  // the log query of a metric query: the selector and its pipeline, without the range and the unwrap
  const pipeline = all(root, 'LogRangeExpr')[0] ?? all(root, 'LogExpr')[0]
  if (!pipeline) return null
  const full = pipeline.kids.filter((k) => k.name === 'Selector' || k.name === 'PipelineExpr').map(text).join(' ')
  return { full, stream, filters, conditions: matchersOf(query, all(selectors[0], 'Matcher')).map((matcher) => ({ matcher })) }
}

const FIELD = /^([A-Za-z_][\w.-]*):/

function logsql(query: string): LogQuery | null {
  const q = readLogsQL(query)
  if (!q || q.lateFilter || q.filters.some((f) => /\sor\s/i.test(f))) return null
  const fields = q.filters.filter((f) => FIELD.test(f))
  const at = (piece: string) => query.indexOf(piece)
  const conditions: Condition[] = []
  let unsplit = false
  for (const s of q.stream) {
    const code = s.replace(/"(?:[^"\\]|\\.)*"/g, '""')
    if (/^(?:not\b|!)/i.test(s) || /\bor\b(?!\s*[=!])/i.test(code)) {
      unsplit = true
      continue
    }
    const open = s.indexOf('{')
    for (const m of s.slice(open).matchAll(/([A-Za-z_][\w.]*)\s*(=~|!~|!=|=)\s*"(?:[^"\\]|\\.)*"/g)) {
      const from = at(s) + open + m.index
      conditions.push(...matchersOf(query, [{ name: '', from, to: from + m[0].length, kids: [] }]).map((matcher) => ({ matcher })))
    }
  }
  const judged = new Set<string>()
  for (const f of fields) {
    const m = /^([A-Za-z_][\w.-]*):(=?)("(?:[^"\\]|\\.)*"|[\w./-]+)$/.exec(f)
    if (!m || m[1] === '_msg') continue
    judged.add(f)
    const value = /^["'`]/.test(m[3]) ? stringValue(m[3]) : m[3]
    if (value === null) continue
    conditions.push({ matcher: { label: m[1], operator: '=', value, from: at(f), to: at(f) + f.length }, holds: m[2] === '' })
  }
  const join = (parts: string[]) => parts.join(' ') || '*'
  return {
    full: join([...q.time, ...q.stream, ...q.filters]),
    // the stream and the fields that can be judged: what else is written counts as a filter after them
    stream: join([...q.time, ...q.stream, ...q.filters.filter((f) => judged.has(f))]),
    filters: q.filters.filter((f) => !judged.has(f)),
    conditions,
    unsplit,
  }
}

/**
 * `metric` says the panel drew numbers, so whether the filtered lines are there is not known yet; a panel of lines has
 * already read them and found none.
 */
export async function whyLogs(store: 'loki' | 'victorialogs', query: string, metric: boolean, parser: LRParser | null, reads: LogReads): Promise<ConditionWhy> {
  const q = store === 'loki' ? logql(query, parser) : logsql(query)
  if (!q) return { kind: 'unknown' }
  const count = budget(WHY_READS.logs)
  // LogsQL names no window: its time filters are cut to the range the reads are made over
  const reach = store === 'loki' ? reachOf('loki', query, null) : { window: 0, back: 0 }
  const back = reach?.back ?? 0
  const asked = new Map<string, Promise<LabelRead>>()
  const values = (label: string) => {
    const read = asked.get(label) ?? count(() => reads.values(label, back))
    asked.set(label, read)
    return read
  }
  return capped(async () => {
    if (metric) {
      const there = await count(() => reads.line(q.full, back))
      if (there === null) return { kind: 'unknown' }
      if (there) return { kind: 'match' }
    }
    if (beyondRange(reach, reads.span)) return { kind: 'unknown' }
    if (q.filters.length > 0) {
      const there = await count(() => reads.line(q.stream, back))
      if (there === null) return { kind: 'unknown' }
      if (there) return { kind: 'filters', filters: q.filters }
    }
    let judged = 0
    let names: LabelRead | undefined
    for (const { matcher: m, holds } of q.conditions) {
      const condition = { key: m.label, operator: m.operator, value: m.value }
      // a regex this browser reads another way than the store, or not at all, is not judged
      if (!readable(condition)) continue
      const answer = await values(m.label)
      const found = answer.values ?? []
      // a cut list shows nothing
      if (!answer.available || answer.truncated === true) continue
      const takesNone = !holds && keeps(condition, '')
      if (found.length === 0) {
        // an empty list may be a field the store lists no values of; Loki's label names tell whether the label is there
        if (!reads.names || takesNone) continue
        const listNames = reads.names
        names ??= await count(() => listNames(back))
        const listed = names.values ?? []
        if (names.available && names.truncated !== true && listed.length > 0 && !listed.includes(m.label)) return { kind: 'noLabel', condition: query.slice(m.from, m.to), label: m.label }
        continue
      }
      const some = holds ? found.some((v) => v.includes(m.value)) : found.some((v) => keeps(condition, v))
      // lines without the label are kept too, and the values say nothing of them
      if (!some && takesNone) continue
      judged++
      if (some) continue
      const why = noValue(query, m, found)
      // a LogsQL field filter is not written as a matcher, so no value is offered to put in its place
      return store === 'victorialogs' && why.kind === 'noValue' ? { ...why, fixes: [] } : why
    }
    // here the range is known to hold no line of the query (read above, or by the panel itself)
    if (q.unsplit || judged < q.conditions.length) return { kind: 'unknown' }
    return judged > 1 ? { kind: 'together' } : { kind: 'noLines' }
  })
}

// --- TraceQL ------------------------------------------------------------------------------------------------------------

/** Whether a search of the range finds a trace; null where the store did not say. */
export type FindsTrace = (query: string) => Promise<boolean | null>

/** `metric`: the panel drew numbers, so no search has been made yet. */
export async function whyTraces(query: string, metric: boolean, parser: LRParser | null, finds: FindsTrace): Promise<ConditionWhy> {
  const root = readTree('tempo', query, parser)
  if (!root) return { kind: 'unknown' }
  const filters = all(root, 'SpansetFilter')
  // two span sets put together are not taken apart
  if (filters.length !== 1) return { kind: 'unknown' }
  const split = (n: Node): Node[] => {
    const inner = n.kids.filter((k) => k.name === 'FieldExpression')
    return kid(n, 'And') && inner.length === 2 ? inner.flatMap(split) : [n]
  }
  const conditions = filters[0].kids.filter((k) => k.name === 'FieldExpression').flatMap(split).map((n) => query.slice(n.from, n.to))
  const piped = query.slice(filters[0].to).trim() !== ''
  const spanset = (parts: string[]) => (parts.length ? `{ ${parts.join(' && ')} }` : '{}')
  const count = budget(WHY_READS.traces)
  return capped(async () => {
    if (piped || metric) {
      const there = await count(() => finds(query.slice(filters[0].from, filters[0].to)))
      if (there === null) return { kind: 'unknown' }
      if (there) return { kind: 'calculation' }
    }
    for (let i = 0; i < conditions.length; i++) {
      const there = await count(() => finds(spanset(conditions.filter((_, j) => j !== i))))
      if (there === null) return { kind: 'unknown' }
      if (there) return { kind: 'condition', condition: conditions[i] }
    }
    return { kind: 'unknown' }
  })
}
