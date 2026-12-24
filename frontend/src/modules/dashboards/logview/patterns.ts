// The patterns screen: the shapes Loki's pattern ingester found in the cluster's (or one namespace's) lines, most
// frequent first. One read when the person opens it (k8s-service's /logsearch/patterns, the route Explore's patterns
// use), by the panel's own stream selector, to which the server adds the cluster and namespace matchers.

import { client } from '@/services/api/client'
import type { LogSearchResult } from '@/services/api/types'

import { queryApi } from '../api'
import { logLevel } from '../panels/logLines'

export interface LogPattern {
  pattern: string
  count: number
  first: string
  last: string
  level?: string
}

export interface PatternsAnswer {
  patterns: LogPattern[]
  total: number
  truncated: boolean
  effectiveQuery: string
}

/** The path of the read: a namespace's route when the lines all come from one, else the cluster's. */
export const patternsPath = (namespace?: string): string =>
  namespace ? `/cluster/namespaces/${encodeURIComponent(namespace)}/logsearch/patterns` : '/cluster/logsearch/patterns'

/**
 * The stream selector a log query begins with (`{app="x"}`), as written, or undefined where it has none or an empty one.
 * Quotes (double or back-ticked) may hold a brace; a query that begins otherwise (a metric function, a pipe) has none.
 */
export function selectorOf(expr: string | undefined): string | undefined {
  const s = (expr ?? '').trimStart()
  if (!s.startsWith('{')) return undefined
  let quote = ''
  for (let i = 1; i < s.length; i++) {
    const c = s[i]
    if (quote) {
      if (c === '\\' && quote === '"') i++
      else if (c === quote) quote = ''
    } else if (c === '"' || c === '`') quote = c
    else if (c === '}') {
      const sel = s.slice(0, i + 1)
      return sel.slice(1, -1).trim() === '' ? undefined : sel
    }
  }
  return undefined
}

/**
 * The filter part of a LogsQL query (VictoriaLogs): its text up to the first pipe outside quotes, trimmed, or undefined
 * where that is empty or the query has a comment (`#`), which would take what is appended after it.
 */
export function filterOf(expr: string | undefined): string | undefined {
  const s = expr ?? ''
  let quote = ''
  let end = s.length
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quote) {
      if (c === '\\' && quote !== '`') i++
      else if (c === quote) quote = ''
    } else if (c === '"' || c === "'" || c === '`') quote = c
    else if (c === '#') return undefined
    else if (c === '|') {
      end = i
      break
    }
  }
  const f = s.slice(0, end).trim()
  return f === '' ? undefined : f
}

/** The namespace every line comes from, or undefined where they differ or say none. */
export function onlyNamespace(lines: { namespace: string }[]): string | undefined {
  const first = lines[0]?.namespace
  return first && lines.every((l) => l.namespace === first) ? first : undefined
}

/** How many lines one press on a pattern reads at most. */
export const PATTERN_LINES = 100

/** The longest log query the log search route takes (logsearch.MaxLogQLLength), in bytes. */
export const PATTERN_QUERY_MAX = 4096

// Loki's `<_>` and the placeholders VictoriaLogs' collapse_nums writes (<N> <UUID> <IP4> <TIME> <DATE> <DATETIME>)
const PLACEHOLDER = /<(?:_|[A-Z][A-Z0-9]*)>/
const ESCAPE = /[.*+?^${}()|[\]\\]/g

/** The characters of a pattern the server keeps (logsearch.maxPatternText); a longer one is cut and gets a `…`. */
export const PATTERN_TEXT_MAX = 500

/** The pattern the server cut at its length: PATTERN_TEXT_MAX characters and the `…` it adds. */
export const patternIsCut = (pattern: string): boolean => pattern.endsWith('…') && [...pattern].length === PATTERN_TEXT_MAX + 1

/**
 * A regular expression (RE2 syntax, as both stores read it) matching the lines of a pattern: its text escaped, each
 * placeholder any run. A cut pattern loses its `…` and any half placeholder at its end and stays open at that end.
 * `anchored` (VictoriaLogs, whose patterns keep the rest of the line's characters) holds a whole pattern to the whole line.
 */
export function patternRegex(pattern: string, anchored = false): string {
  const cut = patternIsCut(pattern)
  const text = cut ? pattern.slice(0, -1).replace(/<[_A-Z0-9]*$/, '') : pattern
  const body = text.split(new RegExp(PLACEHOLDER, 'g')).map((part) => part.replace(ESCAPE, '\\$&')).join('.*')
  return anchored && !cut ? `^${body}$` : body
}

export type PatternStore = 'loki' | 'victorialogs'

/** The log query a pressed pattern reads by: the panel's stream selector and a line filter on the pattern; tooLong past the route's limit. */
export function patternQuery(selector: string, pattern: string, store: PatternStore = 'loki'): { q: string } | { tooLong: true } {
  const re = JSON.stringify(patternRegex(pattern, store === 'victorialogs'))
  // a LogsQL filter is always grouped (`{app="x"} a or b` is more than a selector), so the line filter ANDs with all of it; `*` needs none
  const filter = selector === '*' ? '' : `(${selector}) `
  const q = store === 'victorialogs' ? `${filter}_msg:~${re}` : `${selector} |~ ${re}`
  return new TextEncoder().encode(q).length > PATTERN_QUERY_MAX ? { tooLong: true } : { q }
}

export const patternsApi = {
  // the lines of one pattern: the panel's own log read (queryApi.logql, as the person, with its door, minute and audit) once per press
  lines: (cluster: string, namespace: string, range: { start: string; end: string }, q: string, signal?: AbortSignal): Promise<LogSearchResult> =>
    queryApi.logql(cluster, q, range.start, range.end, PATTERN_LINES, signal, undefined, namespace),
  // cluster names the cluster the panel reads (none: the console's)
  read: async (range: { start: string; end: string }, namespace: string | undefined, cluster: string | undefined, signal?: AbortSignal, selector = '{}'): Promise<PatternsAnswer> => {
    const params: Record<string, string> = { q: selector, start: range.start, end: range.end }
    if (cluster) params.cluster = cluster
    const { data } = await client.get(patternsPath(namespace), { params, listStatus: false, signal })
    return data
  },
}

/** The shown and whole counts of a cut list, or null where the answer gives no whole count above what is shown. */
export const patternsMore = (a: Pick<PatternsAnswer, 'patterns' | 'total'>): { count: number; total: number } | null =>
  typeof a.total === 'number' && a.total > a.patterns.length ? { count: a.patterns.length, total: a.total } : null

export type PatternsFailure = 'notServed' | 'other'

/** What the server said of a failed read (its `detail`), if it said anything. */
export const detailOf = (err: unknown): string | undefined => {
  const d = (err as { response?: { data?: { detail?: unknown } } } | null | undefined)?.response?.data?.detail
  return typeof d === 'string' ? d : undefined
}

/** Why a patterns read failed: the store's pattern ingester is off (the server says so in its answer), or anything else. */
export function patternsFailure(detail: string | undefined): PatternsFailure {
  return detail && /pattern_ingester|not served/i.test(detail) ? 'notServed' : 'other'
}

/** A share of all the counted lines past which a pattern is "common". */
export const COMMON_SHARE = 0.05

const WORRYING = /^(?:err|error|fatal|panic|critical|crit|emerg|alert|warn|warning)$/i

/** Whether a pattern is one to keep whatever its count: its level says error or warning, or its text reads as one. */
export function isWorrying(p: LogPattern): boolean {
  if (p.level && WORRYING.test(p.level)) return true
  return logLevel(p.pattern) !== 'other'
}

/**
 * The patterns left once the common ones are hidden: a pattern holding at least COMMON_SHARE of the lines counted goes,
 * unless it is an error or a warning (how often a line comes says nothing of how much it matters, and a burst of errors
 * must not vanish into the noise).
 */
export function denoise(patterns: LogPattern[]): LogPattern[] {
  const total = patterns.reduce((n, p) => n + p.count, 0)
  if (total <= 0) return patterns
  return patterns.filter((p) => p.count / total < COMMON_SHARE || isWorrying(p))
}
