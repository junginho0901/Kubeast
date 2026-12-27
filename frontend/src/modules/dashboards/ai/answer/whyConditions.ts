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

// `offset`: the query of a log verdict read that much earlier than the range (below zero: later)
export type ConditionWhy = { offset?: string } & (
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
)

class Spent extends Error {}
class Unanswered extends Error {}

const BLAMES = new Set<ConditionWhy['kind']>(['noValue', 'noLabel', 'filters', 'together', 'noLines'])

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

/** The text without its `#` comments; a `#` inside a string is not one. */
const uncommented = (text: string) => text.replace(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`)|#[^\n]*/g, (_, string?: string) => string ?? '')

/** The label matchers among the nodes, their strings' escapes read; one whose string cannot be read is left out. */
function matchersOf(query: string, nodes: Node[]): Matcher[] {
  return nodes.flatMap((n) => {
    const m = MATCHER.exec(uncommented(query.slice(n.from, n.to)))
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
  // the range windows over one selector, nested ones added up, in seconds
  window: number
}

// this grammar puts them over the whole of `a op b offset 1w`, where Prometheus puts them on `b` alone: which selector
// they move is not told from such a tree, so no label under one is judged
const MOVED = /^(OffsetExpr|StepInvariantExpr)$/

/**
 * Where `offset` and `@` stand in a query: what each of their nodes holds past the expression under it. Taken from the
 * tree and not looked for in the text, which may write them in many ways (`offset +1w`, a comment between).
 */
const modifiersOf = (tree: Node): { from: number; to: number }[] => all(tree, MOVED).map((n) => ({ from: n.kids[0].to, to: n.to })).sort((a, b) => a.from - b.from)

/**
 * What each selector, by where it starts and in the order written, reads besides the panel's range: one pass of the
 * tree, however many selectors it holds. Null where it cannot be told (`offset`, `@`, a duration that is not read).
 */
function reachesOf(query: string, n: Node, over: Reach | null = { window: 0 }, out = new Map<number, Reach | null>()): Map<number, Reach | null> {
  let reach = over
  if (MOVED.test(n.name)) reach = null
  else if (reach && (n.name === 'MatrixSelector' || n.name === 'SubqueryExpr')) {
    const s = seconds(/\[\s*([^\]:]*?)\s*[\]:]/.exec(uncommented(query.slice(n.kids[0].to, n.to)))?.[1] ?? '')
    reach = s === null ? null : { window: reach.window + s }
  }
  if (n.name === 'VectorSelector') out.set(n.from, reach)
  for (const k of n.kids) reachesOf(query, k, reach, out)
  return out
}

/** The reach of the first selector as written, which the viewer's filters are checked against. */
export function firstReach(query: string, parser: LRParser | null): Reach | null {
  const root = readTree('prometheus', query, parser)
  return (root && reachesOf(query, root).values().next().value) ?? null
}

/**
 * The window and offset of a LogQL query of one stream selector, taken from the tree: a string or a comment may hold the
 * same words. 'moved' where it has an offset that is not read, so the time it reads at cannot be told.
 */
function logReach(query: string, parser: LRParser | null): (Reach & { offset: number; written?: string }) | 'moved' | null {
  const root = readTree('loki', query, parser)
  if (!root) return null
  const duration = (n: Node) => {
    const d = kid(n, 'Duration')
    return d ? query.slice(d.from, d.to) : ''
  }
  const at = all(root, 'OffsetExpr')[0]
  const moved = at ? /^(-?)\s*([\w.]+)$/.exec(duration(at)) : null
  const by = moved ? seconds(moved[2]) : null
  if (at && (!moved || by === null)) return 'moved'
  const ranges = all(root, 'Range').map((n) => seconds(duration(n)))
  if (ranges.some((s) => s === null)) return null
  const window = Math.max(0, ...(ranges as number[]))
  return moved ? { window, offset: moved[1] ? -(by as number) : (by as number), written: `${moved[1]}${moved[2]}` } : { window, offset: 0 }
}

/** A window longer than the panel's range holds series and lines the range itself does not show: no condition is blamed by it. */
export const beyondRange = (reach: Reach | null, span: number | undefined): boolean => reach === null || (span !== undefined && reach.window > span)

// --- PromQL -------------------------------------------------------------------------------------------------------------

export interface MetricReads {
  // the length of the panel's range in seconds
  span?: number
  // the label values where the selector reads: the range and its window before it
  labels: (label: string, selector: string, reach: Reach) => Promise<LabelRead>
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

const WRAPS = /^MatrixSelector$/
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
  const tree = readTree('prometheus', query, parser)
  // without `offset` and `@`, at the same places, the tree binds the operators as Prometheus does; they are put back
  // by where each ends (endOf)
  if (!tree) return { kind: 'unknown' }
  const modifiers = modifiersOf(tree)
  const plain = modifiers.reduce((q, m) => q.slice(0, m.from) + ' '.repeat(m.to - m.from) + q.slice(m.to), query)
  const root = readTree('prometheus', plain, parser)
  if (!root) return { kind: 'unknown' }
  const reaches = reachesOf(query, tree)
  // `@ start()` and `@ end()` are the ends of a range: an instant read gives them another meaning
  if (all(tree, 'AtModifierPreprocessors').length > 0) return { kind: 'unknown' }
  const selectors = required(plain, root)
  if (selectors.length === 0) return { kind: 'unknown' }
  const count = budget(WHY_READS.prometheus)
  // an `offset` or `@` that starts where a node ends is its last selector's: the node is read with it
  const endOf = (n: Node) => modifiers.reduce((to, m) => (m.from === to ? m.to : to), n.to)
  const written = (n: Node) => query.slice(n.from, endOf(n))
  const sent = new Map<string, Promise<LabelRead>>()
  const labels = (reach: Reach) => (label: string, selector: string) => {
    const key = JSON.stringify([label, selector, reach.window])
    const read = sent.get(key) ?? count(() => reads.labels(label, selector, reach))
    sent.set(key, read)
    return read
  }
  return capped(async () => {
    for (const s of selectors) {
      const id = kid(s.node, 'Identifier')
      const reach = reaches.get(s.node.from) ?? null
      if (!id || reach === null || beyondRange(reach, reads.span)) continue
      const matchers = matchersOf(query, all(s.node, /LabelMatcher$/)).filter((m) => m.label !== '__name__')
      if (matchers.length === 0) continue
      const filters: AdhocFilter[] = matchers.map((m) => ({ key: m.label, operator: m.operator, value: m.value }))
      const why = await whyFilters(query.slice(id.from, id.to), filters, labels(reach))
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
      const { node } = read(s)
      const text = written(node)
      // counted, so the store answers one number and not every series; a range is counted by what is in it
      const asked = all(node, /^(MatrixSelector|SubqueryExpr)$/).length > 0 ? `count(present_over_time(${text}))` : `count(${text})`
      // two selectors under one subquery are one read
      if (asks.has(asked)) continue
      asks.add(asked)
      const gone = await count(() => reads.empty(asked))
      if (gone === null) return { kind: 'unknown' }
      // a subquery of more than a selector can be empty for its own comparison: that is not a metric with no series
      if (gone) return inner(node).name === 'SubqueryExpr' && inner(inner(node).kids[0]).name !== 'VectorSelector' ? { kind: 'unknown' } : { kind: 'noSeries', selector: text }
    }
    // up the first selector's own chain, one step at a time
    const first = read(selectors[0])
    let below = first.node
    for (let i = first.above.length - 1; i >= 0; i--) {
      const node = first.above[i]
      if (STEPS.test(node.name)) {
        const gone = await count(() => reads.empty(`count(${written(node)})`))
        if (gone === null) return { kind: 'unknown' }
        if (gone) {
          const sides = node.kids.filter((k) => !/Modifier/.test(k.name))
          // `> 0.5` rather than the whole query again
          const step = node.name === 'BinaryExpr' && sides[0] === below ? query.slice(sides[1].from, endOf(node)) : written(node)
          return { kind: 'step', step }
        }
      }
      below = node
    }
    return { kind: 'match' }
  })
}

// --- LogQL and LogsQL ---------------------------------------------------------------------------------------------------

/** The most one log read may span: the server refuses a longer one. */
export const LOG_READ_MAX_SECONDS = 24 * 3600

// `shift`: the query's offset, which moves both ends of the range back. `before`: 0 for that range, else the read is of
// the so many seconds just before its start.
export interface LogReads {
  // the length of the panel's range in seconds
  span?: number
  // whether the range holds a line of the query; null where the store did not say
  line: (query: string, shift: number, before: number) => Promise<boolean | null>
  values: (label: string, shift: number, before: number) => Promise<LabelRead>
  // the label names of the range (Loki only)
  names?: (shift: number, before: number) => Promise<LabelRead>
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
  const reach = store === 'loki' ? logReach(query, parser) : { window: 0, offset: 0, written: undefined }
  if (reach === 'moved') return { kind: 'unknown' }
  const shift = reach?.offset ?? 0
  const sent = new Map<string, Promise<unknown>>()
  const once = <T>(key: unknown[], read: () => Promise<T>): Promise<T> => {
    const id = JSON.stringify(key)
    const made = (sent.get(id) as Promise<T> | undefined) ?? count(read)
    sent.set(id, made)
    return made
  }

  // `before` 0 judges by the range alone; else what the range does not show is also looked for that far before it
  const judge = async (before: number): Promise<ConditionWhy> => {
    const line = async (q: string) => {
      const there = await once(['line', 0, q], () => reads.line(q, shift, 0))
      if (there !== false || !before) return there
      const earlier = await once(['line', before, q], () => reads.line(q, shift, before))
      if (earlier === null) throw new Unanswered()
      return earlier
    }
    const listed = async (key: unknown[], read: (back: number) => Promise<LabelRead>, enough: (values: string[]) => boolean): Promise<LabelRead> => {
      const now = await once([...key, 0], () => read(0))
      if (!before || !now.available || now.truncated === true || enough(now.values ?? [])) return now
      const earlier = await once([...key, before], () => read(before))
      if (!earlier.available || earlier.truncated === true) throw new Unanswered()
      return { available: true, values: [...new Set([...(now.values ?? []), ...(earlier.values ?? [])])] }
    }
    if (metric) {
      const there = await line(q.full)
      if (there === null) return { kind: 'unknown' }
      if (there) return { kind: 'match' }
    }
    if (beyondRange(reach, reads.span)) return { kind: 'unknown' }
    if (q.filters.length > 0) {
      const there = await line(q.stream)
      if (there === null) return { kind: 'unknown' }
      if (there) return { kind: 'filters', filters: q.filters }
    }
    let judged = 0
    for (const { matcher: m, holds } of q.conditions) {
      const condition = { key: m.label, operator: m.operator, value: m.value }
      // a regex this browser reads another way than the store, or not at all, is not judged
      if (!readable(condition)) continue
      const passes = (values: string[]) => (holds ? values.some((v) => v.includes(m.value)) : values.some((v) => keeps(condition, v)))
      const answer = await listed(['values', m.label], (back) => reads.values(m.label, shift, back), passes)
      const found = answer.values ?? []
      // a cut list shows nothing
      if (!answer.available || answer.truncated === true) continue
      const takesNone = !holds && keeps(condition, '')
      if (found.length === 0) {
        // an empty list may be a field the store lists no values of; Loki's label names tell whether the label is there
        const listNames = reads.names
        if (!listNames || takesNone) continue
        const names = await listed(['names'], (back) => listNames(shift, back), (all) => all.includes(m.label))
        const there = names.values ?? []
        if (names.available && names.truncated !== true && there.length > 0 && !there.includes(m.label)) return { kind: 'noLabel', condition: query.slice(m.from, m.to), label: m.label }
        continue
      }
      const some = passes(found)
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
  }

  const verdict = await capped(async () => {
    const first = await judge(0)
    const window = reach?.window ?? 0
    // a verdict that blames something is looked at again with the window before the range, where one log read may hold it;
    // with no read left for that, or no answer to it, the verdict of the range stands
    if (!window || window > LOG_READ_MAX_SECONDS || !BLAMES.has(first.kind)) return first
    try {
      return await judge(window)
    } catch {
      return first
    }
  })
  return reach?.written && verdict.kind !== 'unknown' && verdict.kind !== 'limit' ? { ...verdict, offset: reach.written } : verdict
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
