// Whether a query the AI wrote is in the language of the store it goes to. Explore's box and the panel editor judge with
// this one function. It says `other` only where the text cannot be the store's language, so a correct query is not held
// back; what it cannot tell is `unsure` (the query goes in, with a notice).

import type { LRParser } from '@lezer/lr'

import { CHECK_LANG, checkQuery, loadParser, pairProblems, type CheckLang } from './queryCheck'
import type { QueryStore } from './completion'
import { blankComments, isLogsQLStats } from '../logsql'

export type AnswerFit = 'ok' | 'unsure' | 'other'

const STRINGS = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`/g
// what the marks below read: no strings, and each run of blanks (a comment's among them) as one, so none is gone over again from every place in it
const bareOf = (text: string): string => text.replace(STRINGS, '""').replace(/\s+/g, ' ')
// a metric name written against its selector, as PromQL writes it (LogsQL's `_stream:{…}` ends in a colon)
const METRIC_SELECTOR = /[A-Za-z_][A-Za-z0-9_:]*(?<!:)\{/
// TraceQL's scoped attributes inside a spanset
const TRACEQL_MARK = /\{\s*!?\(?\s*(?:resource\.|span\.|\.[A-Za-z_])/
const LOGSQL_MARK = /(?:^|[\s(])(?:_time|_msg|_stream):|\|\s*stats\s/
// a query that opens with a metrics function (LogsQL has these only after `| stats`)
const PROMQL_CALL = /^\s*(?:sum|avg|min|max|count|topk|bottomk|rate|irate|increase|histogram_quantile|quantile|(?:count|sum|avg|rate|bytes)_over_time|bytes_rate)\s*(?:(?:by|without)\s*\([^)]*\)\s*)?\(/
// LogsQL writes `!=` and `!~` after a stream selector too, so only LogQL's own two filters tell the languages apart
const LOGQL_PIPE = /\}\s*(?:\|=|\|~)/
// what LogsQL has no form of: a range in brackets after a selector or a metric, LogQL's own stages, TraceQL's joins
const RANGE = /(?<!:)\[\s*(?:\d+(?:ms|[smhdwy])(?:\d+(?:ms|[smhd]))*|\$\{?\w+\}?)\s*(?::[^\]]*)?\]/
const LOGQL_STAGE = /\}[^}]*\|\s*(?:json|logfmt|line_format|label_format|unwrap)\b/
const TRACEQL_ONLY = /\{[^{}]*(?:&&|[<>])|\}\s*(?:>>|<<|&&|\|\|)\s*\{/
// a function against its parenthesis, or with its grouping: `sum (a OR b)` alone is also two LogsQL filters
const PROMQL_CALL_CLOSE = /^\s*[a-z_]+(?:\(|\s*(?:by|without)\s*\()/
// What only the other language writes, so a text its parser reads with it is not taken silently as LogsQL:
// TraceQL: a value without quotes, an empty or `true` filter, a scoped intrinsic (LogsQL's stream filter quotes every value)
const TRACEQL_WRITES = /\{\s*(?:true\s*)?\}|\{[^{}]*?[\w.:]+\s*(?:=~|!~|!=|=(?!~))\s*[^"\s{}]|\{\s*(?:span|trace):/
// LogQL: a stage after a stream selector that parses lines or compares a label with a number
const LOGQL_WRITES = /\}[^}]*\|\s*(?:(?:pattern|regexp)\s+""|unpack\s*(?:\||$)|[A-Za-z_][\w.]*\s*[<>]=?\s*[\d"])/
// PromQL: spaced operators, a function against its parenthesis (its parser knows which names are functions), `offset` with a duration
const PROMQL_WRITES = /==|\s(?:[-+*/%^]|[<>]=?)\s|^\s*[a-z][a-z0-9_]*(?:\(|\s+(?:by|without)\s*\()|\boffset\s+\d+[a-z]/
// a stage that keeps lines by a label, as LogQL writes it and LogsQL does not
const LOGQL_LABEL_STAGE = /\}\s*\|\s*[A-Za-z_][\w.]*\s*(?:=|!=|!~)/
const TRACE_ID = /^(?:[0-9a-f]{16}|[0-9a-f]{32})$/i

const parses = (text: string, parser: LRParser | null, lang: CheckLang): boolean => !!parser && checkQuery(text, parser, lang).length === 0

// LogsQL has no parser here, so a text is another language's only on a mark LogsQL cannot hold
async function logsqlFit(text: string, bare: string): Promise<AnswerFit> {
  if (LOGQL_PIPE.test(bare)) return 'other'
  const marked = LOGSQL_MARK.test(bare) || isLogsQLStats(text)
  const call = PROMQL_CALL.test(bare)
  if (!marked && (RANGE.test(bare) || (call && bare.includes('{')))) return 'other'
  const [promql, logql, traceql] = await Promise.all([loadParser('promql'), loadParser('logql'), loadParser('traceql')])
  if (LOGQL_STAGE.test(bare) && parses(text, logql, 'logql')) return 'other'
  if ((TRACEQL_MARK.test(bare) || TRACEQL_ONLY.test(bare)) && !LOGSQL_MARK.test(bare) && parses(text, traceql, 'traceql')) return 'other'
  if (!marked && (METRIC_SELECTOR.test(bare) || (call && PROMQL_CALL_CLOSE.test(bare))) && parses(text, promql, 'promql')) return 'other'
  if ((!marked && call && parses(text, promql, 'promql')) || LOGQL_LABEL_STAGE.test(bare)) return 'unsure'
  if (!LOGSQL_MARK.test(bare) && ((TRACEQL_WRITES.test(bare) && parses(text, traceql, 'traceql')) || (LOGQL_WRITES.test(bare) && parses(text, logql, 'logql')) || (PROMQL_WRITES.test(bare) && parses(text, promql, 'promql')))) return 'unsure'
  return pairProblems(text, CHECK_LANG.victorialogs).length === 0 ? 'ok' : 'unsure'
}

export async function answerFit(store: QueryStore, expr: string): Promise<AnswerFit> {
  const lang = CHECK_LANG[store]
  const text = expr.trim()
  const bare = bareOf(text)
  if (store === 'victorialogs') return logsqlFit(text, bareOf(blankComments(text)))
  // a trace store also takes a trace's id alone
  if (store === 'tempo' && TRACE_ID.test(text)) return 'ok'
  const own = await loadParser(lang)
  if (own && checkQuery(text, own, lang).length === 0) return 'ok'
  // what its own parser cannot read and holds no selector is another language's: LogQL's vector(1) and a comment's quotes pass above
  if (store !== 'prometheus' && !bare.includes('{')) return 'other'
  if (!own) return 'ok'
  if (pairProblems(text, lang).length > 0) return 'unsure'
  if (LOGSQL_MARK.test(bare)) return 'other'
  const [promql, logql, traceql] = await Promise.all([loadParser('promql'), loadParser('logql'), loadParser('traceql')])
  if (store === 'prometheus') return parses(text, logql, 'logql') || parses(text, traceql, 'traceql') ? 'other' : 'unsure'
  if (store === 'loki') {
    return (parses(text, traceql, 'traceql') && TRACEQL_MARK.test(bare)) || (parses(text, promql, 'promql') && METRIC_SELECTOR.test(bare)) ? 'other' : 'unsure'
  }
  return !TRACEQL_MARK.test(bare) && (parses(text, logql, 'logql') || parses(text, promql, 'promql')) ? 'other' : 'unsure'
}
