// Whether a query the AI wrote is in the language of the store it goes to. Explore's box and the panel editor judge with
// this one function. It says `other` only where the text cannot be the store's language, so a correct query is not held
// back; what it cannot tell is `unsure` (the query goes in, with a notice).

import type { LRParser } from '@lezer/lr'

import { CHECK_LANG, checkQuery, loadParser, pairProblems, type CheckLang } from './queryCheck'
import type { QueryStore } from './completion'

export type AnswerFit = 'ok' | 'unsure' | 'other'

const STRINGS = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`/g
// a metric name written against its selector, as PromQL writes it (LogsQL's `_stream:{…}` ends in a colon)
const METRIC_SELECTOR = /[A-Za-z_][A-Za-z0-9_:]*(?<!:)\{/
// TraceQL's scoped attributes inside a spanset
const TRACEQL_MARK = /\{\s*!?\(?\s*(?:resource\.|span\.|\.[A-Za-z_])/
const LOGSQL_MARK = /(?:^|[\s(])(?:_time|_msg|_stream):|\|\s*stats\s/
// a query that opens with a metrics function (LogsQL has these only after `| stats`)
const PROMQL_CALL = /^\s*(?:sum|avg|min|max|count|topk|bottomk|rate|irate|increase|histogram_quantile|quantile|(?:count|sum|avg|rate|bytes)_over_time|bytes_rate)\s*(?:(?:by|without)\s*\([^)]*\)\s*)?\(/
// LogsQL writes `!=` and `!~` after a stream selector too, so only LogQL's own two filters tell the languages apart
const LOGQL_PIPE = /\}\s*(?:\|=|\|~)/
const TRACE_ID = /^(?:[0-9a-f]{16}|[0-9a-f]{32})$/i

const parses = (text: string, parser: LRParser | null, lang: CheckLang): boolean => !!parser && checkQuery(text, parser, lang).length === 0

export async function answerFit(store: QueryStore, expr: string): Promise<AnswerFit> {
  const lang = CHECK_LANG[store]
  const text = expr.trim()
  const bare = text.replace(STRINGS, '""')
  if (store === 'victorialogs') {
    if (PROMQL_CALL.test(bare) || LOGQL_PIPE.test(bare) || TRACEQL_MARK.test(bare) || METRIC_SELECTOR.test(bare)) return 'other'
    return pairProblems(text, lang).length === 0 ? 'ok' : 'unsure'
  }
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
