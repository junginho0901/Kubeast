// The log query builder of Explore: label matchers, a text to look for and what to count, written as LogQL (Loki) or
// LogsQL (VictoriaLogs). Pure text work: choosing a label or a value reads nothing here (the box reads the names through
// the same one-minute completion source), and no part of the text a person has typed is ever sent anywhere.

import { LOGSQL_FIELD_NAME } from '../../logsql'
import { LABEL_NAME } from '../completion'

export type LogBuilderStore = 'loki' | 'victorialogs'
export type MatchOp = '=' | '!=' | '=~' | '!~'
export const MATCH_OPS: MatchOp[] = ['=', '!=', '=~', '!~']

export interface Matcher {
  label: string
  op: MatchOp
  value: string
}

export type LogMode = 'lines' | 'count'

export interface LogBuilderState {
  matchers: Matcher[]
  // a phrase the lines must hold ('' for none)
  contains: string
  mode: LogMode
  // the window a LogQL count is taken over
  window: string
}

export const COUNT_WINDOWS = ['1m', '5m', '15m', '1h']
export const EMPTY_STATE: LogBuilderState = { matchers: [], contains: '', mode: 'lines', window: '5m' }

export type MatcherProblem = 'noMatcher' | 'badLabel' | 'badRegex' | 'conflict' | 'needsPositive'

/** A label's name by the store's rule (LogsQL's field names hold dots). */
export const labelNameFits = (store: LogBuilderStore, name: string): boolean => (store === 'victorialogs' ? LOGSQL_FIELD_NAME : LABEL_NAME).test(name)

/** A string as a double-quoted value, backslash and quote escaped, a line break written out. */
export function quote(v: string): string {
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`
}

function unquote(s: string): string {
  return s.replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c))
}

function regexFits(v: string): { ok: boolean; matchesEmpty: boolean } {
  try {
    return { ok: true, matchesEmpty: new RegExp(`^(?:${v})$`).test('') }
  } catch {
    return { ok: false, matchesEmpty: false }
  }
}

/**
 * Why the matchers cannot make a query, or null. A label is named by the store's rule; a regular expression must
 * compile; one label is not held equal to two values; and Loki's stream selector needs one matcher that does not match
 * an empty value (`=` with a value, or `=~` that does not match ''), so a selector of `!=` and `!~` alone is refused.
 */
export function matcherProblem(store: LogBuilderStore, matchers: Matcher[]): MatcherProblem | null {
  if (matchers.length === 0) return 'noMatcher'
  const equal = new Map<string, string>()
  let positive = false
  for (const m of matchers) {
    if (!labelNameFits(store, m.label)) return 'badLabel'
    if (m.op === '=~' || m.op === '!~') {
      if (!regexFits(m.value).ok) return 'badRegex'
    }
    if (m.op === '=') {
      const had = equal.get(m.label)
      if (had !== undefined && had !== m.value) return 'conflict'
      equal.set(m.label, m.value)
    }
    if (m.op === '=' && m.value !== '') positive = true
    if (m.op === '=~' && m.value !== '' && !regexFits(m.value).matchesEmpty) positive = true
  }
  if (store === 'loki' && !positive) return 'needsPositive'
  return null
}

const selector = (matchers: Matcher[]) => `{${matchers.map((m) => `${m.label}${m.op}${quote(m.value)}`).join(', ')}}`

/** The query the state writes, or '' while its matchers cannot make one. */
export function buildLogQuery(store: LogBuilderStore, s: LogBuilderState): string {
  if (matcherProblem(store, s.matchers)) return ''
  const sel = selector(s.matchers)
  const phrase = s.contains.trim() === '' ? '' : s.contains
  if (store === 'loki') {
    const lines = phrase ? `${sel} |= ${quote(phrase)}` : sel
    if (s.mode === 'lines') return lines
    const window = COUNT_WINDOWS.includes(s.window) ? s.window : '5m'
    return `count_over_time(${lines} [${window}])`
  }
  const lines = phrase ? `${sel} ${quote(phrase)}` : sel
  return s.mode === 'lines' ? lines : `${lines} | stats count()`
}

const MATCHER = /^\s*([A-Za-z_][A-Za-z0-9_.]*)\s*(=~|!~|!=|=)\s*"((?:[^"\\\n]|\\.)*)"\s*(?:,|$)/

/**
 * The state a query is of, when it is one the builder writes (a selector, then at most one phrase, a LogQL count of
 * that, a LogsQL `| stats count()`); null for any other text, which the builder then leaves alone.
 */
export function parseLogQuery(store: LogBuilderStore, text: string): LogBuilderState | null {
  let rest = text.trim()
  let mode: LogMode = 'lines'
  let window = '5m'
  if (store === 'loki') {
    const c = /^count_over_time\(([\s\S]*)\s\[(\w+)\]\)$/.exec(rest)
    if (c && COUNT_WINDOWS.includes(c[2])) {
      mode = 'count'
      window = c[2]
      rest = c[1].trim()
    }
  } else if (/\|\s*stats\s+count\(\)$/.test(rest)) {
    mode = 'count'
    rest = rest.replace(/\|\s*stats\s+count\(\)$/, '').trim()
  }
  const open = /^\{([\s\S]*?)\}\s*([\s\S]*)$/.exec(rest)
  if (!open) return null
  const matchers: Matcher[] = []
  let body = open[1]
  while (body.trim() !== '') {
    const m = MATCHER.exec(body)
    if (!m) return null
    matchers.push({ label: m[1], op: m[2] as MatchOp, value: unquote(m[3]) })
    body = body.slice(m[0].length)
  }
  if (matchers.length === 0) return null
  let contains = ''
  const tail = open[2].trim()
  if (tail !== '') {
    const p = (store === 'loki' ? /^\|=\s*"((?:[^"\\\n]|\\.)*)"$/ : /^"((?:[^"\\\n]|\\.)*)"$/).exec(tail)
    if (!p) return null
    contains = unquote(p[1])
  }
  return { matchers, contains, mode, window }
}

/** The most values the builder lists for one label (the completion source's own most). */
export const VALUES_LISTED_MAX = 50
