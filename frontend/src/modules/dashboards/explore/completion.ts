// Explore's completion: what is being written at the caret of a PromQL or LogQL query, the words that fit there, and
// the text once one is taken. The words of the language are Prometheus's own (promql/parser v0.316.0, the parser
// k8s-service reads queries with: its functions.go and lex.go, without the experimental ones its parser options
// refuse); the names and values come from the store through the scoped routes of the queries (source.ts).

import { LOGSQL_PIPES, LOGSQL_STATS_FUNCTIONS } from '../logsql'

export type QueryStore = 'prometheus' | 'loki' | 'victorialogs' | 'tempo'

export type ContextKind = 'metric' | 'labelName' | 'labelValue' | 'grouping' | 'duration' | 'logStage'

export interface CompletionContext {
  kind: ContextKind
  // the word written so far, and the part of the text a pick replaces
  prefix: string
  from: number
  to: number
  // labelName and labelValue: the metric the selector is of, when it names one by its name
  metric?: string
  // labelValue: the label, its operator and the quote the value opened with ('' while none is written yet)
  label?: string
  op?: string
  quote?: string
  // labelValue: the value's closing quote is at `to`
  closed?: boolean
  // logStage of LogsQL: the word follows `| stats`, so it is a stats function and not a pipe
  stats?: boolean
}

export type SuggestionKind = 'metric' | 'function' | 'aggregation' | 'keyword' | 'label' | 'value' | 'duration' | 'stage'

export interface Suggestion {
  kind: SuggestionKind
  // what the list shows and what goes in place of the context's range
  label: string
  insert: string
  // where the caret goes within insert, its end when unset
  caret?: number
  // the metric's type or help
  detail?: string
}

export const METRIC_NAME = /^[A-Za-z_:][A-Za-z0-9_:]*$/

// a name a selector can ask for: a dotted one (OpenTelemetry's) by a pattern only
const SELECTED_NAME = /^[A-Za-z_:][A-Za-z0-9_:.]*$/

/** Whether a label read's selector can name this metric. */
export const selectable = (name: string): boolean => SELECTED_NAME.test(name)

/** The series selector a label read asks: one metric by its name, several by a pattern of their names; none for no usable name. */
export function seriesSelector(metric: string | readonly string[] = ''): string | undefined {
  const names = (typeof metric === 'string' ? [metric] : metric).filter(selectable)
  if (names.length === 0) return undefined
  if (names.length === 1 && METRIC_NAME.test(names[0])) return names[0]
  // the dot is the one character of these names a pattern reads as another
  return `{__name__=~"${names.join('|').replaceAll('.', '[.]')}"}`
}
export const LABEL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

// promql/parser v0.316.0 functions.go, the entries not marked Experimental
export const PROMQL_FUNCTIONS = [
  'abs', 'absent', 'absent_over_time', 'acos', 'acosh', 'asin', 'asinh', 'atan', 'atanh', 'avg_over_time', 'ceil',
  'changes', 'clamp', 'clamp_max', 'clamp_min', 'cos', 'cosh', 'count_over_time', 'day_of_month', 'day_of_week',
  'day_of_year', 'days_in_month', 'deg', 'delta', 'deriv', 'exp', 'first_over_time', 'floor', 'histogram_avg',
  'histogram_count', 'histogram_fraction', 'histogram_quantile', 'histogram_stddev', 'histogram_stdvar', 'histogram_sum',
  'hour', 'idelta', 'increase', 'irate', 'label_join', 'label_replace', 'last_over_time', 'ln', 'log10', 'log2',
  'max_over_time', 'min_over_time', 'minute', 'month', 'pi', 'predict_linear', 'present_over_time', 'quantile_over_time',
  'rad', 'rate', 'resets', 'round', 'scalar', 'sgn', 'sin', 'sinh', 'sort', 'sort_desc', 'sqrt', 'stddev_over_time',
  'stdvar_over_time', 'sum_over_time', 'tan', 'tanh', 'time', 'timestamp', 'vector', 'year',
]

// lex.go's aggregators but limitk and limit_ratio (IsExperimentalAggregator)
export const PROMQL_AGGREGATIONS = ['sum', 'avg', 'count', 'min', 'max', 'group', 'stddev', 'stdvar', 'topk', 'bottomk', 'count_values', 'quantile']

// lex.go's operators and keywords a query writes as words, without the experimental ones (smoothed, anchored, fill)
export const PROMQL_KEYWORDS = ['by', 'without', 'on', 'ignoring', 'group_left', 'group_right', 'offset', 'bool', 'and', 'or', 'unless', 'atan2']

// the words after which a parenthesis holds label names
const GROUPING = new Set(['by', 'without', 'on', 'ignoring', 'group_left', 'group_right'])

// a range's durations: the built-in interval variables the panels write in (interval.ts), then common ones
export const DURATIONS = ['$__rate_interval', '$__interval', '$__range', '1m', '5m', '10m', '30m', '1h', '6h', '1d']

// LogQL's line filters and parsers after the stream selector
export const LOG_STAGES: Suggestion[] = [
  { kind: 'stage', label: '|= ""', insert: '|= ""', caret: 4 },
  { kind: 'stage', label: '!= ""', insert: '!= ""', caret: 4 },
  { kind: 'stage', label: '|~ ""', insert: '|~ ""', caret: 4 },
  { kind: 'stage', label: '!~ ""', insert: '!~ ""', caret: 4 },
  { kind: 'stage', label: '| json', insert: '| json' },
  { kind: 'stage', label: '| logfmt', insert: '| logfmt' },
  { kind: 'stage', label: '| pattern ""', insert: '| pattern ""', caret: 11 },
  { kind: 'stage', label: '| regexp ""', insert: '| regexp ""', caret: 10 },
  { kind: 'stage', label: '| line_format ""', insert: '| line_format ""', caret: 15 },
  { kind: 'stage', label: '| label_format', insert: '| label_format ' },
  { kind: 'stage', label: '| drop', insert: '| drop ' },
  { kind: 'stage', label: '| keep', insert: '| keep ' },
]

const WORD = /[A-Za-z0-9_:]/
const isWord = (c: string | undefined) => !!c && WORD.test(c)

interface Open {
  ch: '{' | '[' | '('
  at: number
  // the word just before it (spaces between allowed): a selector's metric, a function's or a keyword's name
  word: string
}

interface Scan {
  stack: Open[]
  // the string the caret is in: its quote and where it opened
  str: { quote: string; at: number } | null
  comment: boolean
}

function wordBefore(text: string, at: number): string {
  let i = at - 1
  while (i >= 0 && /\s/.test(text[i])) i--
  const end = i + 1
  while (i >= 0 && isWord(text[i])) i--
  return text.slice(i + 1, end)
}

// The delimiters open at `end`, the string the caret is in and whether it is in a comment (# to the end of the line,
// in PromQL and LogQL alike).
function scan(text: string, end: number): Scan {
  const stack: Open[] = []
  let str: Scan['str'] = null
  for (let i = 0; i < end; i++) {
    const c = text[i]
    if (str) {
      if (c === '\\' && str.quote !== '`') {
        i++
        continue
      }
      if (c === str.quote) str = null
      continue
    }
    if (c === '#') {
      const nl = text.indexOf('\n', i)
      if (nl < 0 || nl >= end) return { stack, str: null, comment: true }
      i = nl
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      str = { quote: c, at: i }
      continue
    }
    if (c === '{' || c === '[' || c === '(') {
      stack.push({ ch: c, at: i, word: wordBefore(text, i) })
      continue
    }
    if (c === '}' || c === ']' || c === ')') {
      const want = c === '}' ? '{' : c === ']' ? '[' : '('
      if (stack.length && stack[stack.length - 1].ch === want) stack.pop()
    }
  }
  return { stack, str, comment: false }
}

// Where the item the caret is in starts within a selector or a list: after the last comma outside strings.
function itemStart(text: string, open: number, end: number): number {
  let start = open + 1
  let quote = ''
  for (let i = open + 1; i < end; i++) {
    const c = text[i]
    if (quote) {
      if (c === '\\' && quote !== '`') i++
      else if (c === quote) quote = ''
      continue
    }
    if (c === '"' || c === "'" || c === '`') quote = c
    else if (c === ',') start = i + 1
  }
  return start
}

function closingQuote(text: string, from: number, quote: string): number | null {
  for (let i = from; i < text.length; i++) {
    const c = text[i]
    if (c === '\\' && quote !== '`') {
      i++
      continue
    }
    if (c === quote) return i
    if (c === '\n') return null
  }
  return null
}

function wordEnd(text: string, at: number): number {
  let i = at
  while (i < text.length && isWord(text[i])) i++
  return i
}

const WORDS_NOT_METRICS = new Set([...PROMQL_FUNCTIONS, ...PROMQL_AGGREGATIONS, ...PROMQL_KEYWORDS])

function metricOf(word: string): string | undefined {
  return word && METRIC_NAME.test(word) && !WORDS_NOT_METRICS.has(word) ? word : undefined
}

function unescape(s: string): string {
  return s.replace(/\\(.)/g, '$1')
}

/** What is being written at `caret`, or null where nothing is offered (a number, a comment, a string of no selector). */
export function contextAt(store: QueryStore, text: string, caret: number): CompletionContext | null {
  // TraceQL is not completed yet: its attribute names are the trace store's, not a label list
  if (store === 'tempo') return null
  const at = Math.max(0, Math.min(caret, text.length))
  const { stack, str, comment } = scan(text, at)
  if (comment) return null
  const top = stack[stack.length - 1]
  // LogsQL's field names hold dots (k8s.namespace.name)
  const vl = store === 'victorialogs'
  const NAME = vl ? '[A-Za-z_][A-Za-z0-9_.]*' : '[A-Za-z_][A-Za-z0-9_]*'
  const nameEnd = (from: number) => {
    let i = from
    while (i < text.length && (isWord(text[i]) || (vl && text[i] === '.'))) i++
    return i
  }

  if (str) {
    // a label's value: {label="va|
    if (top?.ch !== '{') return null
    const head = text.slice(itemStart(text, top.at, str.at), str.at)
    const m = new RegExp(`^\\s*(${NAME})\\s*(=~|!~|!=|=)\\s*$`).exec(head)
    if (!m) return null
    const close = closingQuote(text, at, str.quote)
    return {
      kind: 'labelValue', prefix: unescape(text.slice(str.at + 1, at)), from: str.at + 1, to: close ?? at,
      label: m[1], op: m[2], quote: str.quote, closed: close !== null, metric: metricOf(top.word),
    }
  }

  if (top?.ch === '{') {
    const item = text.slice(itemStart(text, top.at, at), at)
    const name = new RegExp(`^\\s*(${NAME})?$`).exec(item)
    if (name) {
      const prefix = name[1] ?? ''
      return { kind: 'labelName', prefix, from: at - prefix.length, to: nameEnd(at), metric: metricOf(top.word) }
    }
    const op = new RegExp(`^\\s*(${NAME})\\s*(=~|!~|!=|=)\\s*$`).exec(item)
    if (op) return { kind: 'labelValue', prefix: '', from: at, to: at, label: op[1], op: op[2], quote: '', closed: false, metric: metricOf(top.word) }
    return null
  }

  if (vl) {
    // a field name in `by (`, then a pipe's word after |, then a stats function after | stats
    if (top?.ch === '(' && top.word.toLowerCase() === 'by') {
      const item = text.slice(itemStart(text, top.at, at), at)
      const name = new RegExp(`^\\s*(${NAME})?$`).exec(item)
      if (!name) return null
      const prefix = name[1] ?? ''
      return { kind: 'grouping', prefix, from: at - prefix.length, to: nameEnd(at) }
    }
    if (stack.length > 0) return null
    const stats = /\|\s*stats\s+(?:by\s*\([^)]*\)\s*)?([A-Za-z_]*)$/i.exec(text.slice(0, at))
    if (stats) return { kind: 'logStage', prefix: stats[1], from: at - stats[1].length, to: wordEnd(text, at), stats: true }
    const pipe = /\|\s*([A-Za-z_]*)$/.exec(text.slice(0, at))
    if (pipe) return { kind: 'logStage', prefix: pipe[1], from: at - pipe[1].length, to: wordEnd(text, at) }
    return null
  }

  if (store === 'loki') {
    // a stage after a stream selector that has closed: the run of letters back to the last space
    if (stack.length > 0 || !text.slice(0, at).includes('}')) return null
    let i = at
    while (i > 0 && !/\s/.test(text[i - 1])) i--
    const token = text.slice(i, at)
    if (token && !/^[|!]/.test(token)) return null
    if (!token && !/\}\s*$|\S\s+$/.test(text.slice(0, at))) return null
    return { kind: 'logStage', prefix: token, from: i, to: at }
  }

  if (top?.ch === '[') {
    const inside = text.slice(top.at + 1, at)
    if (!/^[A-Za-z0-9_$]*$/.test(inside)) return null
    let to = at
    while (to < text.length && /[A-Za-z0-9_$]/.test(text[to])) to++
    return { kind: 'duration', prefix: inside, from: top.at + 1, to }
  }

  if (top?.ch === '(' && GROUPING.has(top.word)) {
    const item = text.slice(itemStart(text, top.at, at), at)
    const name = /^\s*([A-Za-z_][A-Za-z0-9_]*)?$/.exec(item)
    if (!name) return null
    const prefix = name[1] ?? ''
    return { kind: 'grouping', prefix, from: at - prefix.length, to: wordEnd(text, at) }
  }

  // a word outside selectors and strings: a metric, a function or a keyword
  let i = at
  while (i > 0 && isWord(text[i - 1])) i--
  const prefix = text.slice(i, at)
  if (/^[0-9]/.test(prefix)) return null
  if (i > 0 && (text[i - 1] === '$' || text[i - 1] === '.')) return null
  return { kind: 'metric', prefix, from: i, to: wordEnd(text, at) }
}

/** Whether the list opens by itself after a keystroke that wrote `typed`: a word begun, or a mark that opens a place. */
export function opensBy(ctx: CompletionContext | null, typed: string): boolean {
  if (!ctx) return false
  if (ctx.prefix.length > 0) return true
  switch (ctx.kind) {
    case 'labelValue': return typed === '"' || typed === "'" || typed === '`' || typed === '=' || typed === '~'
    case 'labelName': return typed === '{' || typed === ','
    case 'grouping': return typed === '(' || typed === ','
    case 'duration': return typed === '['
    case 'logStage': return typed === '|'
    default: return false
  }
}

const lower = (s: string) => s.toLowerCase()

/** How well a word fits a prefix: 0 the same, 1 begins with it, 2 holds it, -1 not at all (any case). */
export function fit(word: string, prefix: string): number {
  if (!prefix) return 1
  const w = lower(word)
  const p = lower(prefix)
  if (w === p) return 0
  if (w.startsWith(p)) return 1
  return w.includes(p) ? 2 : -1
}

const KIND_ORDER: Record<SuggestionKind, number> = { function: 0, aggregation: 0, keyword: 1, metric: 2, label: 2, value: 2, duration: 2, stage: 2 }

/** The suggestions that fit the prefix, best first: by fit, then the language's words before the store's, then as given. */
export function rank(items: Suggestion[], prefix: string, max = 50): Suggestion[] {
  const seen = new Set<string>()
  const kept: { s: Suggestion; i: number; f: number }[] = []
  items.forEach((s, i) => {
    const f = fit(s.label, prefix)
    const key = `${s.kind}:${s.label}`
    if (f < 0 || seen.has(key)) return
    seen.add(key)
    kept.push({ s, i, f })
  })
  return kept
    .sort((a, b) => a.f - b.f || KIND_ORDER[a.s.kind] - KIND_ORDER[b.s.kind] || a.i - b.i)
    .slice(0, max)
    .map(({ s }) => s)
}

/** The language's own words for a context: functions, aggregations and keywords for a word, durations, stages. */
export function languageWords(store: QueryStore, ctx: CompletionContext): Suggestion[] {
  switch (ctx.kind) {
    case 'metric':
      if (store !== 'prometheus') return []
      return [
        ...PROMQL_AGGREGATIONS.map((w): Suggestion => ({ kind: 'aggregation', label: w, insert: `${w}()`, caret: w.length + 1 })),
        ...PROMQL_FUNCTIONS.map((w): Suggestion => ({ kind: 'function', label: w, insert: `${w}()`, caret: w.length + 1 })),
        ...PROMQL_KEYWORDS.map((w): Suggestion => (GROUPING.has(w) ? { kind: 'keyword', label: w, insert: `${w} ()`, caret: w.length + 2 } : { kind: 'keyword', label: w, insert: `${w} ` })),
      ]
    case 'duration':
      return DURATIONS.map((d) => ({ kind: 'duration', label: d, insert: d }))
    case 'logStage':
      if (store === 'victorialogs') {
        return ctx.stats
          ? LOGSQL_STATS_FUNCTIONS.map((w): Suggestion => ({ kind: 'function', label: w, insert: `${w}()`, caret: w.length + 1 }))
          : LOGSQL_PIPES.map((w): Suggestion => ({ kind: 'stage', label: w, insert: `${w} ` }))
      }
      return LOG_STAGES
    default:
      return []
  }
}

/** A label value as the query's string holds it: regex marks escaped for =~ and !~, then the string's own escapes. */
export function valueText(value: string, op: string | undefined, quote: string | undefined): string {
  const v = op === '=~' || op === '!~' ? value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : value
  const q = quote || '"'
  const inner = q === '`' ? v : v.replace(/\\/g, '\\\\').replace(new RegExp(q, 'g'), `\\${q}`)
  return quote ? inner : `"${inner}"`
}

/** The text and caret once `s` is taken in `ctx`. */
export function applySuggestion(text: string, ctx: CompletionContext, s: Suggestion): { text: string; caret: number } {
  const after = text.slice(ctx.to)
  if (ctx.kind === 'labelValue') {
    const v = valueText(s.insert, ctx.op, ctx.quote)
    const next = text.slice(0, ctx.from) + v + after
    return { text: next, caret: ctx.from + v.length + (ctx.closed ? 1 : 0) }
  }
  let insert = s.insert
  let caret = s.caret ?? insert.length
  // a name taken before the operator or the parenthesis already written keeps them
  if (s.kind === 'label' && ctx.kind === 'labelName') {
    if (/^\s*(=~|!~|!=|=)/.test(after)) caret = (insert = s.label).length
    else caret = (insert = `${s.label}=""`).length - 1
  }
  if ((s.kind === 'function' || s.kind === 'aggregation') && /^\s*\(/.test(after)) caret = (insert = s.label).length
  return { text: text.slice(0, ctx.from) + insert + after, caret: ctx.from + caret }
}
