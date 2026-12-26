// Explore's AI help: the request one press makes and the query an answer gives back. It goes through the panel editor's
// route (/ai/screen-assist) with one query A of the box's store and no action but set_query, so the server's checks,
// audit row and daily budget are the editor's. Nothing here runs a query or saves anything: an answer fills the box.

import { MAX_QUERY_TRIES, PLACEHOLDER, requestBody, type AssistAnswer } from '../ai/assist'
import type { QueryScope } from '../ai/queryScope'
import type { QueryStore } from './completion'
import { pickAttributeNames, pickMetricNames, searchWord } from './metricChips'
import { METRIC_NAMES_MAX, type CompletionSource } from './source'

/** The metric names a press sends: the question's one word read once (the store lists the names that hold it, so kube_* is not left past its cut of 200), the read of every name only when that gave none or the question holds no such word, then those and the names the cache holds ranked by the question's words, 200 at most. */
export async function metricNamesFor(source: CompletionSource, question: string): Promise<string[]> {
  const read = async (prefix: string) => (await source.suggest({ kind: 'metric', prefix, from: 0, to: 0 })).items.filter((s) => s.kind === 'metric').map((s) => s.label)
  const word = searchWord(question)
  let found = word ? await read(word) : []
  if (found.length === 0) found = await read('')
  return pickMetricNames(question, [...new Set([...found, ...(source.cachedMetrics?.()?.names ?? [])])], METRIC_NAMES_MAX)
}

/** The most label or attribute names a press sends (the request body's own cut). */
export const ATTRIBUTE_NAMES_MAX = 100

/** The label or attribute names of a log or trace store, ranked by the question's words; `failed` says why they could not be read. */
export async function attributeNamesFor(source: CompletionSource, question: string): Promise<{ names: string[]; failed: string }> {
  try {
    return { names: pickAttributeNames(question, (await source.attributeNames?.()) ?? [], ATTRIBUTE_NAMES_MAX), failed: '' }
  } catch (err) {
    return { names: [], failed: readReason(err) }
  }
}

export type ExploreAiTask = 'fix_query' | 'write_query'

export interface ExploreAiInput {
  task: ExploreAiTask
  text: string
  store: QueryStore
  kind: string
  // the query in the box
  expr: string
  // why the last run failed, or ''
  error: string
  range: { from: string; to: string }
  // metric names the cluster has (names only, never values)
  names: string[]
  // a log or trace store's label or attribute names
  labels?: string[]
  // the proposals applied so far
  tries: number
  lang: string
  // what the server holds the answer to (queryScope.ts)
  scope?: QueryScope
}

/** The request body of one press: the box's query as query A, set_query the only action offered. */
export function exploreAiBody(i: ExploreAiInput) {
  return {
    ...requestBody({
      task: i.task, text: i.text, answers: {}, metrics: i.names, labels: i.labels ?? [], window: null, dashboardId: '', tries: i.tries, lang: i.lang,
      time: i.range,
      panel: { kind: i.kind, title: '', unit: '', queries: [{ refId: 'A', store: i.store, expr: i.expr }], thresholds: [], suggested: [], error: i.error, empty: false },
    }),
    actions: ['set_query'],
    ...i.scope,
  }
}

/** The query an answer proposes for query A: set_query's text, none when the answer holds a placeholder or anything else. */
export function queryOf(a: AssistAnswer): string | null {
  if (a.invalid) return null
  for (const action of a.actions) {
    if (action.id !== 'set_query' || action.args.ref_id !== 'A') continue
    const expr = action.args.expr
    if (typeof expr !== 'string' || !expr.trim() || PLACEHOLDER.test(expr)) return null
    return expr.trim()
  }
  return null
}

/** Whether a press may ask for a query: the third applied proposal is the last. */
export const mayAsk = (tries: number): boolean => tries < MAX_QUERY_TRIES

/** The words a failed read gives, for the request's `error`. */
export function readReason(err: unknown): string {
  if (!err) return ''
  const e = err as { response?: { data?: { detail?: unknown } }; message?: string }
  const detail = e.response?.data?.detail
  return (typeof detail === 'string' && detail.trim() ? detail.trim() : e.message || '').slice(0, 600)
}

export type Post = (body: ReturnType<typeof exploreAiBody>) => Promise<AssistAnswer>

export interface ExploreAiResult {
  expr: string | null
  say: string
  tries: number
  // the answer was no object the help could read
  unreadable: boolean
  // the model and the provider's tokens the server reported
  model: string
  usage: AssistAnswer['usage']
  // why no query was given, for the person to choose (NotPut.tsx)
  namespaces?: AssistAnswer['namespace_held']
  store?: AssistAnswer['store']
  unchecked?: string[]
  // the name the query given keeps from the box
  kept?: AssistAnswer['namespace_kept']
}

/** One press: one request, and the query it gives (null when it gave none). */
export async function exploreAsk(post: Post, i: ExploreAiInput): Promise<ExploreAiResult> {
  const a = await post(exploreAiBody(i))
  const expr = queryOf(a)
  return { expr, say: a.say ?? '', tries: a.tries, unreadable: !!a.invalid, model: a.model ?? '', usage: a.usage, namespaces: a.namespace_held, store: a.store, unchecked: a.namespace_unchecked, kept: a.namespace_kept }
}

/** The locale group of a store's fixed questions, which open the floating chat with the text in its box and send nothing (a LogsQL store asks what a LogQL one does). */
export const questionGroup = (store: QueryStore): 'metrics' | 'logs' | 'traces' => (store === 'prometheus' ? 'metrics' : store === 'tempo' ? 'traces' : 'logs')
