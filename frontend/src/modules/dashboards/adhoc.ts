// Ad hoc filters (Grafana's Filter variable): label matchers a viewer adds to every query of a dashboard without
// editing the queries. A filter is a label name, an operator and a value. Nothing a person types is written into a
// query as it is: the name has to be a plain label name, the operator one of four, and the value goes in only inside a
// double-quoted string with its backslash, quote and line breaks escaped, so no value can close the string or the
// selector. A filter that fails these is left out and said (checkFilter), never sent.
//
// A filter goes into the selectors of a PromQL query (every metric name and every {…} block) and into the stream
// selectors of a LogQL query; the queries of the other stores are left as they are. The query is cut into tokens first
// (strings, comments, the label lists of by/without/on/ignoring, brackets), so a name inside a string or a grouping
// list is not taken for a metric.

import { PLAIN_LOG_NAMES, type LogNames } from '@/utils/logNames'
import { repeatBoundsTooCostly } from './structure'

export type AdhocOperator = '=' | '!=' | '=~' | '!~'

export interface AdhocFilter {
  key: string
  operator: AdhocOperator | string
  // the first value: for `=|` and `!=|` the first of values
  value: string
  // a multi-value filter's values, as Grafana keeps them ({key, operator: '=|', value: first, values: [...]})
  values?: string[]
}

/** The two operators of a filter with several values: one of them, none of them. */
export const MULTI_OPERATORS: readonly string[] = ['=|', '!=|']
export const isMulti = (operator: string): boolean => MULTI_OPERATORS.includes(operator)
/** At most this many values in one filter, at most ADHOC_VALUE_MAX characters in each, and ADHOC_VALUES_TOTAL in all of them. */
export const ADHOC_VALUES_MAX = 20
export const ADHOC_VALUES_TOTAL = 4096

/** The values a filter holds: its list for a multi-value operator, else its one value. */
export const valuesOf = (f: AdhocFilter): string[] => (isMulti(f.operator) ? (f.values && f.values.length > 0 ? f.values : [f.value]) : [f.value])

/** A filter of these values: one value keeps `=` and `!=`, several make them `=|` and `!=|` (the regex operators keep one). */
export function withValues(key: string, operator: string, values: string[]): AdhocFilter {
  const base = operator === '=|' ? '=' : operator === '!=|' ? '!=' : operator
  if ((base !== '=' && base !== '!=') || values.length < 2) return { key, operator: base, value: values[0] ?? '' }
  return { key, operator: `${base}|`, value: values[0], values }
}

/** What a filter says in words for a screen that has the words: `key = a`, or `key <oneOf> a, b`. */
export function filterText(f: AdhocFilter, words?: { oneOf: string; noneOf: string }): string {
  if (!isMulti(f.operator)) return `${f.key} ${f.operator} ${f.value}`
  const op = words ? (f.operator === '=|' ? words.oneOf : words.noneOf) : f.operator
  return `${f.key} ${op} ${valuesOf(f).join(', ')}`
}

export const ADHOC_OPERATORS: readonly string[] = ['=', '!=', '=~', '!~']
/** The most filters a dashboard sends at once: each one is another query text, so the shared reads stay few. */
export const ADHOC_MAX = 8
export const ADHOC_VALUE_MAX = 256
const LABEL_NAME = /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/

/** Why a filter is not sent, or null when it is a filter. */
export function checkFilter(f: AdhocFilter): string | null {
  if (!LABEL_NAME.test(f.key)) return 'key'
  if (isMulti(f.operator)) return checkValues(valuesOf(f))
  if (!ADHOC_OPERATORS.includes(f.operator)) return 'operator'
  if (f.value.length > ADHOC_VALUE_MAX) return 'long'
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(f.value)) return 'control'
  if ((f.operator === '=~' || f.operator === '!~') && f.value.length === 0) return 'empty'
  if ((f.operator === '=~' || f.operator === '!~') && repeatBoundsTooCostly(f.value)) return 'regex'
  return null
}

function checkValues(values: string[]): string | null {
  if (values.length > ADHOC_VALUES_MAX || values.reduce((n, v) => n + v.length, 0) > ADHOC_VALUES_TOTAL) return 'many'
  for (const v of values) {
    if (v.length > ADHOC_VALUE_MAX) return 'long'
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v)) return 'control'
    if (v.length === 0) return 'empty'
  }
  return null
}

/** What a key or value box reads to suggest: the label names, or the values of a label that is a plain label name (else nothing is read). */
export function suggestRequest(key: string | null): { fn: 'label_names' | 'label_values'; label?: string } | null {
  if (key === null) return { fn: 'label_names' }
  return LABEL_NAME.test(key) ? { fn: 'label_values', label: key } : null
}

/** The names of a read that can be a filter's key (a name that checkFilter would refuse is not offered). */
export const suggestedKeys = (names: string[]): string[] => names.filter((n) => LABEL_NAME.test(n))

/**
 * The filters with the one that reads as was replaced by next, in its place. The chip being edited is named by what it
 * says, not by its number, so taking another chip off meanwhile moves nothing; when it is gone (it was taken off) next is added.
 */
export function replaceFilter(filters: AdhocFilter[], was: AdhocFilter, next: AdhocFilter): AdhocFilter[] {
  const at = filters.findIndex((f) => sameFilter(f, was))
  return at < 0 ? [...filters, next] : filters.map((f, j) => (j === at ? next : f))
}

/** The filters that may be sent, at most ADHOC_MAX, and those that may not with why. */
export function sendable(filters: AdhocFilter[]): { ok: AdhocFilter[]; refused: Array<{ filter: AdhocFilter; why: string }>; cut: number } {
  const ok: AdhocFilter[] = []
  const refused: Array<{ filter: AdhocFilter; why: string }> = []
  for (const f of filters) {
    const why = checkFilter(f)
    if (why) refused.push({ filter: f, why })
    else ok.push(f)
  }
  return { ok: ok.slice(0, ADHOC_MAX), refused, cut: Math.max(ok.length - ADHOC_MAX, 0) }
}

/** What the floating chat is told of the filters sent: each one's key and operator (and how many values a multi-value one holds), never a value. */
export const layerFilters = (ok: AdhocFilter[]): Array<{ key: string; operator: string; values?: number }> => ok.map((f) => ({ key: f.key, operator: f.operator, ...(isMulti(f.operator) ? { values: valuesOf(f).length } : {}) }))

/** The address's own parameter for the filters a viewer puts on a dashboard that has no ad hoc variable (each key|op|value): kept in the address only, never in the dashboard. */
export const VIEWER_FILTER_PARAM = 'filter'

export const sameFilter = (a: AdhocFilter, b: AdhocFilter) => a.key === b.key && a.operator === b.operator && a.value === b.value && valuesOf(a).join('\n') === valuesOf(b).join('\n')
const OPPOSITE: Record<string, string> = { '=': '!=', '!=': '=' }

/** Where a filter stands among the ones in effect: on, or off with why it cannot be turned on (checkFilter's word, `base` for the opposite of one of the dashboard's base filters, or `full` at the most a dashboard sends, the base filters counted). */
export function filterState(current: AdhocFilter[], f: AdhocFilter, base: AdhocFilter[]): { on: boolean; why?: string } {
  if (current.some((c) => sameFilter(c, f)) || base.some((b) => sameFilter(b, f))) return { on: true }
  const why = checkFilter(f)
  if (why) return { on: false, why }
  const against = (list: AdhocFilter[]) => list.some((c) => c.key === f.key && c.value === f.value && c.operator === OPPOSITE[f.operator])
  if (against(base)) return { on: false, why: 'base' }
  const sent = [...base, ...current.filter((c) => !base.some((b) => sameFilter(b, c)))]
  if (!against(current) && sendable(sent).ok.length >= ADHOC_MAX) return { on: false, why: 'full' }
  return { on: false }
}

/** The one place a filter is added or taken off a list of them (a value menu, and later an AI screen action, call this): the list after, or null when the filter may not be turned on. A filter of the opposite operator on the same label and value is replaced. The dashboard's base filters (not in `current`) count in the most sent, and the opposite of one is refused. */
export function setFilter(current: AdhocFilter[], f: AdhocFilter, on: boolean, base: AdhocFilter[]): AdhocFilter[] | null {
  if (!on) return current.filter((c) => !sameFilter(c, f))
  if (current.some((c) => sameFilter(c, f)) || base.some((b) => sameFilter(b, f))) return current
  if (filterState(current, f, base).why) return null
  return [...current.filter((c) => !(c.key === f.key && c.value === f.value && c.operator === OPPOSITE[f.operator])), f]
}

const quote = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`

/** The matchers of the filters as a selector's inside: key="value",key2!="x". */
export function matchers(filters: AdhocFilter[]): string {
  return sendable(filters).ok.map(matcherOf).join(',')
}

/** A value as a regular expression that matches that text only (RE2 takes a backslash before any punctuation). */
export const regexEscape = (v: string): string => v.replace(/[\\^$.|?*+()[\]{}\-/]/g, '\\$&')

/** One filter as a matcher: key="v", or for several values key=~"a|b" / key!~"a|b" with each value escaped as a regex first and then as a string. */
function matcherOf(f: AdhocFilter): string {
  if (!isMulti(f.operator)) return `${f.key}${f.operator}${quote(f.value)}`
  return `${f.key}${f.operator === '=|' ? '=~' : '!~'}${quote(valuesOf(f).map(regexEscape).join('|'))}`
}

// ---- the URL's form: var-<name>=key|op|value, as Grafana writes it ----

const PIPE = '__gfp__'
const COMMA = '__gfc__'
const unescapeUrl = (s: string) => s.split(PIPE).join('|').split(COMMA).join(',')
export const escapeUrl = (s: string) => s.split('|').join(PIPE).split(',').join(COMMA)

/** The filters of an address's var-<name> values (each key|op|value); an entry that is not one is left out. */
export function parseUrlFilters(values: string[]): AdhocFilter[] {
  const out: AdhocFilter[] = []
  for (const v of values) {
    const parts = v.split('|')
    // a value of no key is the address's "no filters" (var-<name>=|=|), kept so the saved filters do not come back
    if (parts.length < 3 || parts[0] === '') continue
    const operator = unescapeUrl(parts[1])
    // an operator that ends with | (=| or !=|) holds its values in the pieces after it, each its own
    if (isMulti(operator)) {
      const values = parts.slice(2).map(unescapeUrl)
      out.push({ key: unescapeUrl(parts[0]), operator, value: values[0], values })
      continue
    }
    out.push({ key: unescapeUrl(parts[0]), operator, value: unescapeUrl(parts.slice(2).join('|')) })
  }
  return out
}

export function formatUrlFilter(f: AdhocFilter): string {
  if (isMulti(f.operator)) return `${escapeUrl(f.key)}|${escapeUrl(f.operator)}|${valuesOf(f).map(escapeUrl).join('|')}`
  return `${escapeUrl(f.key)}|${escapeUrl(f.operator)}|${escapeUrl(f.value)}`
}

/** The filters Grafana saved in a variable (its filters and baseFilters lists); an entry that is not a filter is left out. */
export function savedFilters(raw: unknown): AdhocFilter[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((x) => {
    const o = x as { key?: unknown; operator?: unknown; value?: unknown; values?: unknown }
    if (typeof o?.key !== 'string' || typeof o.operator !== 'string' || typeof o.value !== 'string') return []
    // the values of a multi-value filter are kept (Grafana's {operator: '=|', value: first, values: [...]})
    if (isMulti(o.operator) && Array.isArray(o.values) && o.values.every((v) => typeof v === 'string')) return [{ key: o.key, operator: o.operator, value: o.value, values: o.values as string[] }]
    return [{ key: o.key, operator: o.operator, value: o.value }]
  })
}

// ---- the queries ----

// words that are not metric names where a bare name may stand
const PROM_WORDS = new Set(['by', 'without', 'on', 'ignoring', 'group_left', 'group_right', 'bool', 'offset', 'and', 'or', 'unless', 'atan2', 'inf', 'nan', 'anchored', 'smoothed'])
const LABEL_LISTS = new Set(['by', 'without', 'on', 'ignoring', 'group_left', 'group_right'])
const NAME_START = /[a-zA-Z_:]/
const NAME_CHAR = /[a-zA-Z0-9_:]/

/** The end of the string literal that starts at i (a quote), or the text's end. */
function stringEnd(s: string, i: number): number {
  const q = s[i]
  let j = i + 1
  while (j < s.length) {
    if (s[j] === '\\' && q !== '`') j += 2
    else if (s[j] === q) return j + 1
    else j += 1
  }
  return s.length
}

/** The end of the {…} block that starts at i: its closing brace, strings passed over. */
function braceEnd(s: string, i: number): number {
  let j = i + 1
  while (j < s.length) {
    const c = s[j]
    if (c === '"' || c === "'" || c === '`') j = stringEnd(s, j)
    else if (c === '}') return j
    else j += 1
  }
  return -1
}

/** A {…} block with the matchers added inside it. */
function withMatchers(block: string, add: string): string {
  const inner = block.slice(1, -1)
  return inner.trim() === '' ? `{${add}}` : `{${inner.replace(/,\s*$/, '')},${add}}`
}

export interface Injected {
  expr: string
  // how many selectors the filters went into
  selectors: number
}

/** A PromQL query with the filters in each of its selectors. A query with none (a number, say) is returned as it is. */
export function injectPromQL(expr: string, filters: AdhocFilter[]): Injected {
  const add = matchers(filters)
  if (!add) return { expr, selectors: 0 }
  let out = ''
  let selectors = 0
  let i = 0
  // the parentheses of a grouping list (by (…)) and the brackets of a range, whose words are no metrics
  let skipDepth = 0
  while (i < expr.length) {
    const c = expr[i]
    if (c === '"' || c === "'" || c === '`') {
      const end = stringEnd(expr, i)
      out += expr.slice(i, end)
      i = end
      continue
    }
    if (c === '#') {
      const end = expr.indexOf('\n', i)
      const stop = end < 0 ? expr.length : end
      out += expr.slice(i, stop)
      i = stop
      continue
    }
    if (c === '[') {
      const end = expr.indexOf(']', i)
      const stop = end < 0 ? expr.length : end + 1
      out += expr.slice(i, stop)
      i = stop
      continue
    }
    if (c === '{') {
      const end = braceEnd(expr, i)
      if (end < 0) {
        out += expr.slice(i)
        break
      }
      out += withMatchers(expr.slice(i, end + 1), add)
      selectors += 1
      i = end + 1
      continue
    }
    if (skipDepth > 0) {
      if (c === '(') skipDepth += 1
      else if (c === ')') skipDepth -= 1
      out += c
      i += 1
      continue
    }
    // a $variable or ${variable} (the built-ins such as $__interval_ms become numbers after this): never a metric name
    if (c === '$') {
      let j = i + 1
      if (expr[j] === '{') {
        const close = expr.indexOf('}', j)
        j = close < 0 ? expr.length : close + 1
      } else while (j < expr.length && NAME_CHAR.test(expr[j])) j += 1
      out += expr.slice(i, j)
      i = j
      continue
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1
      while (j < expr.length && /[0-9a-zA-Z_.]/.test(expr[j])) j += 1
      out += expr.slice(i, j)
      i = j
      continue
    }
    if (NAME_START.test(c)) {
      let j = i + 1
      while (j < expr.length && NAME_CHAR.test(expr[j])) j += 1
      const word = expr.slice(i, j)
      let k = j
      while (k < expr.length && /\s/.test(expr[k])) k += 1
      const next = expr[k]
      if (LABEL_LISTS.has(word) && next === '(') {
        out += expr.slice(i, k)
        skipDepth = 1
        out += '('
        i = k + 1
        continue
      }
      // a function or aggregation (followed by a parenthesis), a keyword, or a name that has its own {…}: no bare selector here
      // an aggregation may name its grouping first: sum by (pod) (…)
      // (only the next few characters are looked at, so a long query is walked once)
      const grouping = /^(by|without)\s*\(/.test(expr.slice(k, k + 16))
      if (next === '(' || grouping || PROM_WORDS.has(word.toLowerCase()) || next === '{') {
        out += word
        i = j
        continue
      }
      out += `${word}{${add}}`
      selectors += 1
      i = j
      continue
    }
    out += c
    i += 1
  }
  return { expr: out, selectors }
}

/**
 * A LogQL query with the filters in each of its stream selectors ({app="x"}): the ones outside strings and comments.
 * With the store's stream labels told, a filter on another name (structured metadata) is a label filter after the
 * selector, since a selector matches stream labels only.
 */
export function injectLogQL(expr: string, filters: AdhocFilter[], streams?: ReadonlySet<string>, names: LogNames = PLAIN_LOG_NAMES): Injected {
  const ok = sendable(filters).ok
  if (ok.length === 0) return { expr, selectors: 0 }
  // a pod label that is structured metadata is no stream label, whether or not the store's were read
  const metadata = names.pod ? undefined : names.podMetadata
  const after = ok.filter((f) => f.key === metadata || (!!streams && !streams.has(f.key)))
  const inside = ok.filter((f) => !after.includes(f))
  // a namespace, pod or container is kept with the line; another name may be one a parser of the query takes out of it
  const kept = (f: AdhocFilter) => [...FIELDS, names.namespace, names.pod, names.container, names.podMetadata].includes(f.key)
  const stageOf = (of: AdhocFilter[]) => of.map((f) => ` | ${matcherOf(f)}`).join('')
  let out = ''
  let selectors = 0
  let i = 0
  while (i < expr.length) {
    const c = expr[i]
    if (c === '"' || c === "'" || c === '`') {
      const end = stringEnd(expr, i)
      out += expr.slice(i, end)
      i = end
    } else if (c === '#') {
      const end = expr.indexOf('\n', i)
      const stop = end < 0 ? expr.length : end
      out += expr.slice(i, stop)
      i = stop
    } else if (c === '{' && expr[i - 1] !== '$') { // ${var} is no selector
      const end = braceEnd(expr, i)
      if (end < 0) {
        out += expr.slice(i)
        break
      }
      const block = expr.slice(i, end + 1)
      // {} needs a matcher inside to be a selector at all
      const at = after.length > 0 && (block.slice(1, -1).trim() !== '' || inside.length > 0) ? stageAt(expr, end + 1) : null
      const add = (at === null ? ok : inside).map(matcherOf).join(',')
      const written = add === '' ? block : withMatchers(block, add)
      selectors += 1
      if (at === null) {
        out += written
        i = end + 1
        continue
      }
      const parsed = afterParsers(expr, at)
      out += written + expr.slice(end + 1, at) + stageOf(after.filter(kept)) + expr.slice(at, parsed) + stageOf(after.filter((f) => !kept(f)))
      i = parsed
    } else {
      out += c
      i += 1
    }
  }
  return { expr: out, selectors }
}

/** The end of the spaces and comments that start at i. */
function pastBlank(s: string, i: number): number {
  return i + (/^(?:\s|#[^\n]*)*/.exec(s.slice(i))?.[0].length ?? 0)
}

/**
 * Where a label filter goes for the selector that ends at i: right after it (also before the parenthesis around it),
 * or after its range and offset when a pipeline or an unwrap follows the range, since LogQL takes a pipeline on one
 * side of the range only.
 */
function stageAt(expr: string, i: number): number {
  const next = pastBlank(expr, i)
  if (expr[next] !== '[') return i
  const close = expr.indexOf(']', next)
  if (close < 0) return i
  let end = close + 1
  const offset = /^offset\s+-?[\w.${}]+/.exec(expr.slice(pastBlank(expr, end)))
  if (offset) end = pastBlank(expr, end) + offset[0].length
  const piped = pastBlank(expr, end)
  return expr[piped] === '|' || expr[piped] === '!' ? end : i
}

/** The end of the last parser stage (json, logfmt, pattern, regexp, unpack) of the pipeline that starts at i; i without one. */
function afterParsers(expr: string, i: number): number {
  let at = i
  let j = pastBlank(expr, i)
  while (expr[j] === '|' || expr[j] === '!') {
    const parser = /^\|\s*(?:json|logfmt|pattern|regexp|unpack)\b/.test(expr.slice(j, j + 40))
    let depth = 0
    let last = j + 1
    j += /[=~>]/.test(expr[j + 1] ?? '') ? 2 : 1
    while (j < expr.length) {
      const c = expr[j]
      if (c === '"' || c === "'" || c === '`') j = stringEnd(expr, j)
      else if (/\s|#/.test(c)) {
        j = pastBlank(expr, j)
        continue
      } else if (depth === 0 && /[|![\])]/.test(c)) break
      else {
        depth += c === '(' ? 1 : c === ')' ? -1 : 0
        j += 1
      }
      last = j
    }
    if (parser) at = last
  }
  return at
}

/** The key of a panel's ext that leaves it out of the dashboard's ad hoc filters (the panel then reads as it was written). */
export const ADHOC_EXCLUDE_KEY = 'adhoc.exclude'

/** A panel the dashboard leaves out of the ad hoc filters (its ext says so). */
export const adhocExcluded = (panel: { ext?: Record<string, unknown>; queries?: unknown } | undefined): boolean => panel?.ext?.[ADHOC_EXCLUDE_KEY] === true

/** Whether the filters could go into a panel's reads: it has a shown query on a store they are written into (Prometheus or Loki). */
export function adhocReaches(panel: { queries?: Array<{ store?: string; hide?: boolean }> } | undefined): boolean {
  return (panel?.queries ?? []).some((q) => !q.hide && ['prometheus', 'loki'].includes(q.store || 'prometheus'))
}

/** The filters a panel reads with: none when the dashboard or the viewer left it out. */
export const adhocFor = (panel: { ext?: Record<string, unknown>; queries?: unknown } | undefined, filters: AdhocFilter[] | undefined, viewerOff: boolean): AdhocFilter[] | undefined => (viewerOff || adhocExcluded(panel) ? [] : filters)

/** What the two stores answered about label names, by the store a query names ('' = the cluster's default one). A store not in a map was not asked, or its whole list could not be read. */
export interface FilterLabels {
  // the log names among the filter keys that the metrics store has no label for
  metricsLack: ReadonlyMap<string, ReadonlySet<string>>
  // the log store's stream labels
  stream: ReadonlyMap<string, ReadonlySet<string>>
}

const FIELDS = ['namespace', 'pod', 'container'] as const

/** The log store's name for namespace, pod or container; the pod's may be structured metadata. */
const logNameOf = (field: (typeof FIELDS)[number], names: LogNames): string => (field === 'pod' ? names.pod || names.podMetadata || '' : names[field])

/** The metrics name (namespace, pod, container) of a filter key that is the log store's own name for one, else null. */
const metricsNameOf = (key: string, names: LogNames): string | null => FIELDS.find((field) => logNameOf(field, names) === key && field !== key) ?? null

/** The filter keys that are log names other than the metrics ones: the only ones the metrics store is asked about. */
export const logNamesAmong = (filters: AdhocFilter[], names: LogNames): string[] => [...new Set(filters.map((f) => f.key).filter((k) => metricsNameOf(k, names) !== null))]

/** The filters as a Prometheus query takes them: a log name the metrics store has no label for reads as the metrics name. */
export function inMetricNames(filters: AdhocFilter[], names: LogNames, lacking: ReadonlySet<string> | undefined): AdhocFilter[] {
  if (!lacking || lacking.size === 0) return filters
  return filters.map((f) => {
    const name = lacking.has(f.key) ? metricsNameOf(f.key, names) : null
    return name ? { ...f, key: name } : f
  })
}

/** The query as the store takes it: filters written in for a Prometheus or Loki one, the others left as they are. known is what that store answered (FilterLabels). */
export function injectFilters(store: string, expr: string, filters: AdhocFilter[] | undefined, names: LogNames = PLAIN_LOG_NAMES, known?: ReadonlySet<string>): string {
  if (!filters || filters.length === 0) return expr
  if (store === 'prometheus') return injectPromQL(expr, inMetricNames(filters, names, known)).expr
  if (store === 'loki') return injectLogQL(expr, inLogNames(filters, names), known, names).expr
  return expr
}

// the keys namespace, pod and container are the metrics' words: a log selector takes the store's own name for them. Any other
// key, the store's own name included, stays; with no name told the key stays too (dropping it would widen the read).
function inLogNames(filters: AdhocFilter[], names: LogNames): AdhocFilter[] {
  return filters.map((f) => {
    const name = f.key === 'namespace' || f.key === 'pod' || f.key === 'container' ? logNameOf(f.key, names) : ''
    return name ? { ...f, key: name } : f
  })
}
