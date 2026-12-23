// The syntax check of a query written in Explore or a panel editor: the lezer parsers of PromQL, LogQL and TraceQL
// (Apache-2.0 packages, imported on first use so the first screen's bundle holds none of them) find where a query stops
// being valid, and the messages are ours. LogsQL has no parser to use, so only its brackets and quotes are paired.
// No server is asked: the check runs in the browser on a pause in typing.

import type { LRParser } from '@lezer/lr'

import { REFERENCE } from '../variables'
import type { QueryStore } from './completion'

export type CheckLang = 'promql' | 'logql' | 'traceql' | 'logsql'

export const CHECK_LANG: Record<QueryStore, CheckLang> = { prometheus: 'promql', loki: 'logql', tempo: 'traceql', victorialogs: 'logsql' }

/** The pause in typing after which a query is checked, and what a box says while it waits. */
export const CHECK_DEBOUNCE_MS = 300
/** A longer query is not checked (a pasted dump would hold the page). */
export const CHECK_MAX_CHARS = 20000

export interface QueryProblem {
  from: number
  to: number
  /** i18n key under dashboards.explore.check and its values */
  key: 'syntax' | 'unclosed' | 'unmatched' | 'quote'
  params: Record<string, string>
}

// --- the parsers, loaded once ----------------------------------------------------------------------------------------

const loaded = new Map<CheckLang, LRParser>()
const loading = new Map<CheckLang, Promise<LRParser | null>>()

/** The parser of a language, imported on the first ask; null for LogsQL (none) or when the import failed. */
export function loadParser(lang: CheckLang): Promise<LRParser | null> {
  if (lang === 'logsql') return Promise.resolve(null)
  const have = loaded.get(lang)
  if (have) return Promise.resolve(have)
  let p = loading.get(lang)
  if (!p) {
    const get = lang === 'promql'
      ? import('@prometheus-io/lezer-promql').then((m) => m.parser)
      : lang === 'logql'
        ? import('@grafana/lezer-logql').then((m) => m.parser)
        : import('@grafana/lezer-traceql').then((m) => m.parser)
    p = get.then((parser) => { loaded.set(lang, parser); return parser }, () => { loading.delete(lang); return null })
    loading.set(lang, p)
  }
  return p
}

/** The parser if it is already loaded (the AI's proposal check reads it without waiting). */
export const loadedParser = (lang: CheckLang): LRParser | null => loaded.get(lang) ?? null

// --- variables -------------------------------------------------------------------------------------------------------

const BRACKET_VARIABLE = /\[\[\w+?(?::\w+)?\]\]/y

/** For each character: 0 = plain, 1 = inside [...], 2 = inside a quoted string. */
function zones(text: string, lang: CheckLang): Uint8Array {
  const z = new Uint8Array(text.length)
  let quote = ''
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      z[i] = 2
      if (c === '\\' && quote !== '`') { i++; if (i < text.length) z[i] = 2 } else if (c === quote) quote = ''
      continue
    }
    // a # outside a string is a comment to the end of the line in PromQL and LogQL: its quotes and variables are text
    if (c === '#' && (lang === 'promql' || lang === 'logql')) {
      const end = text.indexOf('\n', i)
      const stop = end < 0 ? text.length : end
      z.fill(2, i, stop)
      i = stop - 1
      continue
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; z[i] = 2; continue }
    if (lang !== 'traceql' && lang !== 'logsql') {
      if (c === '[') {
        // a [[variable]] is a variable, not two range brackets
        BRACKET_VARIABLE.lastIndex = i
        const v = BRACKET_VARIABLE.exec(text)
        if (v) {
          z.fill(depth > 0 ? 1 : 0, i, i + v[0].length)
          i += v[0].length - 1
          continue
        }
        depth++
      } else if (c === ']' && depth > 0) { z[i] = 1; depth--; continue }
    }
    z[i] = depth > 0 ? 1 : 0
  }
  return z
}

/**
 * The text with each dashboard variable replaced by a word of the same length, so a parser sees a query and every
 * position it reports is a position of the text. In a range ([$__rate_interval]) or after `offset` the word is a duration,
 * after a comparison operator or as the first argument of topk a number, elsewhere an identifier; inside a quoted string
 * the variable stays (it is text there).
 */
export function maskVariables(text: string, lang: CheckLang = 'promql'): string {
  const z = zones(text, lang)
  return text.replace(REFERENCE, (match: string, ...rest: unknown[]) => {
    const at = rest[rest.length - 2] as number
    const zone = z[at]
    if (zone === 2) return match
    const pad = ' '.repeat(match.length - 1)
    const before = text.slice(0, at).trimEnd()
    if (zone === 1 || /\boffset$/.test(before)) return `1s${' '.repeat(match.length - 2)}`
    if (/[=<>~+\-*/%^]$/.test(before) || /\b(?:topk|bottomk|approx_topk|quantile_over_time)\($/.test(before)) return `1${pad}`
    return `v${'_'.repeat(match.length - 1)}`
  })
}

// --- brackets and quotes ---------------------------------------------------------------------------------------------

const CLOSERS: Record<string, string> = { '(': ')', '[': ']', '{': '}' }

/** Unpaired brackets and an unfinished string: the one check LogsQL gets, and the clearest message for the rest. */
export function pairProblems(text: string, lang: CheckLang = 'promql'): QueryProblem[] {
  const stack: Array<{ ch: string; at: number }> = []
  let quote = ''
  let quoteAt = 0
  // PromQL and LogQL read a # outside a string as a comment to the end of the line
  const comments = lang === 'promql' || lang === 'logql'
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === '\\' && quote !== '`') i++
      else if (c === quote) quote = ''
      continue
    }
    if (comments && c === '#') {
      const end = text.indexOf('\n', i)
      if (end < 0) break
      i = end
      continue
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; quoteAt = i; continue }
    if (CLOSERS[c]) { stack.push({ ch: c, at: i }); continue }
    if (c === ')' || c === ']' || c === '}') {
      const top = stack[stack.length - 1]
      if (top && CLOSERS[top.ch] === c) stack.pop()
      else return [{ from: i, to: i + 1, key: 'unmatched', params: { close: c } }]
    }
  }
  if (quote) return [{ from: quoteAt, to: text.length, key: 'quote', params: { quote } }]
  const open = stack[stack.length - 1]
  if (open) return [{ from: open.at, to: open.at + 1, key: 'unclosed', params: { open: open.ch, close: CLOSERS[open.ch] } }]
  return []
}

// --- the check -------------------------------------------------------------------------------------------------------

/**
 * Where a query is not valid, at most one place (what follows the first error is mostly its echo). Empty for a valid
 * query, a blank one and one past CHECK_MAX_CHARS. `parser` null checks pairs only.
 */
export function checkQuery(text: string, parser: LRParser | null, lang: CheckLang = 'promql'): QueryProblem[] {
  if (text.trim() === '' || text.length > CHECK_MAX_CHARS) return []
  const pairs = pairProblems(text, lang)
  if (pairs.length > 0 || !parser) return pairs
  const tree = parser.parse(maskVariables(text, lang))
  let found: { from: number; to: number } | null = null
  tree.iterate({
    enter(node) {
      if (found) return false
      if (node.type.isError) { found = { from: node.from, to: node.to }; return false }
      return undefined
    },
  })
  if (!found) return []
  const hit: { from: number; to: number } = found
  let { from, to } = hit
  // an error with no width (a query cut at its end) is shown on the character before it, or the first one
  if (to <= from) {
    if (from > 0) { to = from; from -= 1 } else to = Math.min(1, text.length)
  }
  from = Math.min(from, text.length)
  to = Math.min(Math.max(to, from), text.length)
  if (to === from && from > 0) from -= 1
  return [{ from, to, key: 'syntax', params: { text: text.slice(from, from + 12).replace(/\s+/g, ' ') } }]
}

/** The check with the parser only if it is already loaded: null while it is not (the caller lets the query through). */
export function checkLoaded(store: QueryStore, text: string): QueryProblem[] | null {
  const lang = CHECK_LANG[store]
  if (lang === 'logsql') return checkQuery(text, null, lang)
  const parser = loadedParser(lang)
  return parser ? checkQuery(text, parser, lang) : null
}

// --- function arguments (signature help) -----------------------------------------------------------------------------

// Prometheus's function reference (prometheus.io/docs/prometheus/latest/querying/functions) and operators page: the
// arguments of each function by position. A name not listed here and in the one-argument list has no help.
const ARGS: Record<string, string[]> = {
  absent: ['v instant-vector'], absent_over_time: ['v range-vector'], clamp: ['v instant-vector', 'min scalar', 'max scalar'],
  clamp_max: ['v instant-vector', 'max scalar'], clamp_min: ['v instant-vector', 'min scalar'], day_of_month: ['v instant-vector'],
  day_of_week: ['v instant-vector'], day_of_year: ['v instant-vector'], days_in_month: ['v instant-vector'],
  histogram_fraction: ['lower scalar', 'upper scalar', 'b instant-vector'], histogram_quantile: ['φ scalar', 'b instant-vector'],
  hour: ['v instant-vector'], label_join: ['v instant-vector', 'dst_label string', 'separator string', 'src_label string…'],
  label_replace: ['v instant-vector', 'dst_label string', 'replacement string', 'src_label string', 'regex string'],
  minute: ['v instant-vector'], month: ['v instant-vector'], pi: [], predict_linear: ['v range-vector', 't scalar'],
  quantile_over_time: ['φ scalar', 'v range-vector'], round: ['v instant-vector', 'to_nearest scalar'],
  scalar: ['v instant-vector'], sort: ['v instant-vector'], sort_desc: ['v instant-vector'], time: [],
  timestamp: ['v instant-vector'], vector: ['s scalar'], year: ['v instant-vector'],
  topk: ['k scalar', 'v instant-vector'], bottomk: ['k scalar', 'v instant-vector'], quantile: ['φ scalar', 'v instant-vector'],
  count_values: ['label string', 'v instant-vector'], sum: ['v instant-vector'], avg: ['v instant-vector'], count: ['v instant-vector'],
  min: ['v instant-vector'], max: ['v instant-vector'], group: ['v instant-vector'], stddev: ['v instant-vector'], stdvar: ['v instant-vector'],
  // LogQL's byte counters take a log range as the count ones do
  bytes_over_time: ['log-range'], bytes_rate: ['log-range'],
}

const OVER_TIME = ['avg', 'count', 'first', 'last', 'max', 'min', 'present', 'stddev', 'stdvar', 'sum']
const RANGE_ONE = ['changes', 'delta', 'deriv', 'idelta', 'increase', 'irate', 'rate', 'resets', ...OVER_TIME.map((n) => `${n}_over_time`)]
const VECTOR_ONE = [
  'abs', 'acos', 'acosh', 'asin', 'asinh', 'atan', 'atanh', 'ceil', 'cos', 'cosh', 'deg', 'exp', 'floor', 'histogram_avg', 'histogram_count',
  'histogram_stddev', 'histogram_stdvar', 'histogram_sum', 'ln', 'log10', 'log2', 'rad', 'sgn', 'sin', 'sinh', 'sqrt', 'tan', 'tanh',
]

/** The arguments of a function by position, or null when the name has no help. */
export function argumentsOf(name: string): string[] | null {
  if (RANGE_ONE.includes(name)) return ['v range-vector']
  if (VECTOR_ONE.includes(name)) return ['v instant-vector']
  return ARGS[name] ?? null
}

export interface SignaturePlace {
  name: string
  /** the argument the caret is in, from 0 */
  index: number
}

/** The function call the caret is inside (the innermost open parenthesis with a name before it) and which argument it is in. */
export function signatureAt(text: string, caret: number): SignaturePlace | null {
  const stack: Array<{ name: string; commas: number }> = []
  let quote = ''
  let range = 0
  const end = Math.max(0, Math.min(caret, text.length))
  for (let i = 0; i < end; i++) {
    const c = text[i]
    if (quote) {
      if (c === '\\' && quote !== '`') i++
      else if (c === quote) quote = ''
      continue
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue }
    if (c === '[') { range++; continue }
    if (c === ']') { if (range > 0) range--; continue }
    if (range > 0) continue
    if (c === '(') {
      const m = /([A-Za-z_][A-Za-z0-9_:]*)\s*$/.exec(text.slice(0, i))
      stack.push({ name: m ? m[1] : '', commas: 0 })
    } else if (c === ')') stack.pop()
    else if (c === ',' && stack.length > 0) stack[stack.length - 1].commas++
  }
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i].name && argumentsOf(stack[i].name)) return { name: stack[i].name, index: stack[i].commas }
  }
  return null
}

/** `name(a, b)` and the position's argument for Monaco's signature widget. */
export function signatureView(place: SignaturePlace): { label: string; parameters: string[]; active: number } | null {
  const args = argumentsOf(place.name)
  if (!args) return null
  return { label: `${place.name}(${args.join(', ')})`, parameters: args, active: Math.min(place.index, Math.max(0, args.length - 1)) }
}

// --- a result of no rows ---------------------------------------------------------------------------------------------

/** What a pane that read nothing may say about the query: its first syntax problem, null while the check finds none. */
export async function problemsOfRun(store: QueryStore, expr: string): Promise<QueryProblem[]> {
  const lang = CHECK_LANG[store]
  return checkQuery(expr, await loadParser(lang), lang)
}
