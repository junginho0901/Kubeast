// Explore's AI help: the request one press makes and the query an answer gives back. It goes through the panel editor's
// route (/ai/screen-assist) with one query A of the box's store and no action but set_query, so the server's checks,
// audit row and daily budget are the editor's. Nothing here runs a query or saves anything: an answer fills the box.

import { MAX_QUERY_TRIES, PLACEHOLDER, requestBody, type AssistAnswer } from '../ai/assist'
import { serverNotices, type AssistReply, type Notice } from '../ai/postAssist'
import type { QueryScope } from '../ai/queryScope'
import type { QueryStore } from './completion'
import type { Facts } from '../ai/facts'
import { pickAttributeNames } from './metricChips'
import type { CompletionSource } from './source'

/** The most label or attribute names a press sends (the request body's own cut). */
export const ATTRIBUTE_NAMES_MAX = 100

export interface AttributeNames {
  names: string[]
  // how many of `names` the store answered with, where the screen put one of its own among them
  held?: number
  failed: string
  cut: boolean
  missing?: boolean
}

/** The label or attribute names of a log or trace store, ranked by the question's words; `failed` says why some or all
 *  could not be read, `missing` that there is no store, `cut` that the store may hold names that are not in the list.
 *  `known` is a name the screen has from the server (a trace store's namespace attribute): it stands first where the list
 *  is a part or was not read. */
export async function attributeNamesFor(source: CompletionSource, question: string, known?: string): Promise<AttributeNames> {
  const withKnown = (read: AttributeNames): AttributeNames => {
    if (!known || !read.cut || read.missing || read.names.includes(known)) return read
    const names = [known, ...read.names].slice(0, ATTRIBUTE_NAMES_MAX)
    return { ...read, names, held: names.length - 1 }
  }
  try {
    const read = source.attributeRead ? await source.attributeRead() : { names: (await source.attributeNames?.()) ?? [] }
    const names = pickAttributeNames(question, read.names, ATTRIBUTE_NAMES_MAX)
    return withKnown({ names, failed: read.failed ?? '', cut: !!read.truncated || !!read.failed || read.names.length > names.length, ...(read.missing ? { missing: true } : {}) })
  } catch (err) {
    return withKnown({ names: [], failed: readReason(err), cut: true })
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
  // what the screen knows beside the body's other fields (ai/facts.ts)
  facts?: Facts
}

/** The request body of one press: the box's query as query A, set_query the only action offered. */
export function exploreAiBody(i: ExploreAiInput) {
  return {
    ...requestBody({
      task: i.task, text: i.text, answers: i.answers ?? {}, metrics: i.names, labels: i.labels ?? [], window: null, dashboardId: '', tries: i.tries, lang: i.lang,
      time: i.range,
      panel: { kind: i.kind, title: '', unit: '', queries: [{ refId: 'A', store: i.store, expr: i.expr }], thresholds: [], suggested: [], error: i.error, empty: !!i.empty },
    }),
    actions: ['set_query', 'set_time_range'],
    ...i.scope,
    ...(i.facts ? { facts: i.facts } : {}),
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
  // the model's reply ended at its length
  cut: boolean
  // the model and the provider's tokens the server reported
  model: string
  usage: AssistAnswer['usage']
  // why no query was given, for the person to choose (NotPut.tsx)
  namespaces?: AssistAnswer['namespace_held']
  store?: AssistAnswer['store']
  unchecked?: string[]
  // the name the query given keeps from the box
  kept?: AssistAnswer['namespace_kept']
  elsewhere?: AssistAnswer['namespace_elsewhere']
  // the model's questions, the proposals the server dropped, and what is left to fill in
  asks: AssistAnswer['ask']
  dropped: number
  unfilled: string[]
  // the fields an older server did not take (ai/postAssist.ts)
  without?: readonly string[]
  // a query held for a name that may be a part to fill in, which the person may put in as it is
  fill?: { names: string[]; expr: string }
  // something was proposed, put in or not; `queried`: a query was
  proposed: boolean
  queried: boolean
  // the time range the answer sets
  range?: { from: string; to: string }
  // the words the model wants more names for (ai/lookFor.ts)
  lookFor?: AssistReply['look_for']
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
  const queried = a.actions.some((x) => x.id === 'set_query') || dropped.some((d) => d.id === 'set_query')
  const set = a.invalid ? undefined : a.actions.find((x) => x.id === 'set_time_range')?.args
  const range = typeof set?.from === 'string' && typeof set.to === 'string' ? { from: set.from, to: set.to } : undefined
  return { asks: a.ask ?? [], dropped: dropped.length, unfilled, fill, proposed, queried, range, lookFor: a.look_for, without: a.without, notices: serverNotices(a), expr, say: a.say ?? '', tries: a.tries, unreadable: !!a.invalid, cut: !!a.cut, model: a.model ?? '', usage: a.usage, namespaces: a.namespace_held, store: a.store, unchecked: a.namespace_unchecked, kept: a.namespace_kept, elsewhere: a.namespace_elsewhere }
}

/** The locale group of a store's fixed questions, which open the floating chat with the text in its box and send nothing (a LogsQL store asks what a LogQL one does). */
export const questionGroup = (store: QueryStore): 'metrics' | 'logs' | 'traces' => (store === 'prometheus' ? 'metrics' : store === 'tempo' ? 'traces' : 'logs')
