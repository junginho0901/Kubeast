// Explore's AI help: the request one press makes and the query an answer gives back. It goes through the panel editor's
// route (/ai/screen-assist) with one query A of the box's store and no action but set_query, so the server's checks,
// audit row and daily budget are the editor's. Nothing here runs a query or saves anything: an answer fills the box.

import type { MetricInfo } from '../api'
import { MAX_QUERY_TRIES, PLACEHOLDER, requestBody, type AssistAnswer } from '../ai/assist'
import { serverNotices, type AssistReply, type Notice } from '../ai/postAssist'
import type { QueryScope } from '../ai/queryScope'
import type { QueryStore } from './completion'
import { pickAttributeNames, pickMetricNames, searchWord } from './metricChips'
import { METRIC_NAMES_MAX, type CompletionSource } from './source'

export interface MetricRead {
  names: string[]
  // the same names with the type, help and unit the store told of them
  metrics: MetricInfo[]
  // why a read failed, or ''
  failed: string
  // a read gave only part of the store's names
  truncated: boolean
}

/** The metric names a press sends: the question's one word read once (the store lists the names that hold it, so kube_* is not left past its cut of 200), the read of every name only when that gave none or the question holds no such word, then those and the names the cache holds ranked by the question's words, 200 at most. */
export async function metricNamesFor(source: CompletionSource, question: string): Promise<MetricRead> {
  let failed = ''
  let truncated = false
  const types = new Map<string, string>()
  const read = async (prefix: string) => {
    const answer = await source.suggest({ kind: 'metric', prefix, from: 0, to: 0 })
    if (answer.failed) failed = answer.failed
    if (answer.truncated) truncated = true
    return answer.items.filter((s) => s.kind === 'metric').map((s) => {
      if (s.detail) types.set(s.label, s.detail)
      return s.label
    })
  }
  const word = searchWord(question)
  let found = word ? await read(word) : []
  if (found.length === 0) found = await read('')
  const cached = source.cachedMetrics?.()
  const names = pickMetricNames(question, [...new Set([...found, ...(cached?.names ?? [])])], METRIC_NAMES_MAX)
  const told = new Map((cached?.info ?? []).map((m) => [m.name, m]))
  const metrics = names.map((name): MetricInfo => told.get(name) ?? (types.has(name) ? { name, type: types.get(name) } : { name }))
  return { names, metrics, failed, truncated }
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
  // the last run drew nothing and did not fail
  empty?: boolean
  // the person's choices for the model's questions
  answers?: Record<string, string>
}

/** The request body of one press: the box's query as query A, set_query the only action offered. */
export function exploreAiBody(i: ExploreAiInput) {
  return {
    ...requestBody({
      task: i.task, text: i.text, answers: i.answers ?? {}, metrics: i.names, labels: i.labels ?? [], window: null, dashboardId: '', tries: i.tries, lang: i.lang,
      time: i.range,
      panel: { kind: i.kind, title: '', unit: '', queries: [{ refId: 'A', store: i.store, expr: i.expr }], thresholds: [], suggested: [], error: i.error, empty: !!i.empty },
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

const FILL_IN = /<\p{L}[\p{L}\p{N}_.-]*>/u
// a label or field matcher whose whole value is a name in angle brackets, and such a name outside every quoted string
const MATCHED_FILL_IN = /[A-Za-z_][\w.]*["']?\s*(?:=~|!~|!=|:=|=|:)\s*["'`](<\p{L}[\p{L}\p{N}_. -]*>)(?:\.[*+])?["'`]/gu
const QUOTED = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`/g

/** What is left to fill in a proposed query (`<namespace>`, a masked value): none of what the box or the words already held. */
export function unfilledOf(a: AssistAnswer, known: string): string[] {
  const out = new Set<string>()
  for (const action of a.actions) {
    const expr = action.id === 'set_query' ? action.args.expr : undefined
    if (typeof expr !== 'string') continue
    for (const m of expr.matchAll(new RegExp(PLACEHOLDER.source, 'g'))) out.add(m[0])
    for (const m of expr.matchAll(MATCHED_FILL_IN)) out.add(m[1])
    const bare = new RegExp(FILL_IN.source, 'gu')
    for (const m of expr.replace(QUOTED, '""').matchAll(bare)) out.add(m[0])
  }
  return [...out].filter((name) => !known.includes(name))
}

/** A masked value is never put in; any other name in angle brackets may be a real value, so the person chooses. */
export const isMasked = (name: string): boolean => PLACEHOLDER.test(name)

/** Whether a press may ask for a query: the third applied proposal is the last. */
export const mayAsk = (tries: number): boolean => tries < MAX_QUERY_TRIES

/** The words a failed read gives, for the request's `error`. */
export function readReason(err: unknown): string {
  if (!err) return ''
  const e = err as { response?: { data?: { detail?: unknown } }; message?: string }
  const detail = e.response?.data?.detail
  return (typeof detail === 'string' && detail.trim() ? detail.trim() : e.message || '').slice(0, 600)
}

export type Post = (body: ReturnType<typeof exploreAiBody>) => Promise<AssistReply>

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
  // the model's questions, the proposals the server dropped, and what is left to fill in
  asks: AssistAnswer['ask']
  dropped: number
  unfilled: string[]
  // a query held for a name that may be a part to fill in, which the person may put in as it is
  fill?: { names: string[]; expr: string }
  // something was proposed, put in or not
  proposed: boolean
  notices: Notice[]
}

/** One press: one request, and the query it gives (null when it gave none). */
export async function exploreAsk(post: Post, i: ExploreAiInput): Promise<ExploreAiResult> {
  const a = await post(exploreAiBody(i))
  const unfilled = a.invalid ? [] : unfilledOf(a, `${i.expr}\n${i.text}`)
  const held = queryOf(a)
  const expr = unfilled.length > 0 ? null : held
  // queryOf already gives none for a masked value
  const fill = held && unfilled.length > 0 ? { names: unfilled, expr: held } : undefined
  // a query held for its namespace is said on its own, not as a dropped proposal
  const dropped = (a.dropped ?? []).filter((d) => d.reason !== 'namespace_not_listed')
  const proposed = a.actions.length > 0 || dropped.length > 0
  return { asks: a.ask ?? [], dropped: dropped.length, unfilled, fill, proposed, notices: serverNotices(a), expr, say: a.say ?? '', tries: a.tries, unreadable: !!a.invalid, model: a.model ?? '', usage: a.usage, namespaces: a.namespace_held, store: a.store, unchecked: a.namespace_unchecked, kept: a.namespace_kept }
}

/** The locale group of a store's fixed questions, which open the floating chat with the text in its box and send nothing (a LogsQL store asks what a LogQL one does). */
export const questionGroup = (store: QueryStore): 'metrics' | 'logs' | 'traces' => (store === 'prometheus' ? 'metrics' : store === 'tempo' ? 'traces' : 'logs')
