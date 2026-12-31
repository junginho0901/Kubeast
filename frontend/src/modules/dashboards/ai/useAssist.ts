import { asFractions, offeredFractions, type DrawnRange } from './thresholdScale'
import { emptyValuesWhy, offerValues, type ValueOffer } from './valueOffer'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'

import { useAIState } from '@/hooks/usePrometheusQuery'
import { api } from '@/services/api'
import { client } from '@/services/api/client'
import { hasPermission, parsePermissions } from '@/utils/permissions'
import { clustersApi } from '@/services/api/clusters'
import { uiLang } from '@/utils/uiLang'
import { changesDashboard, type EditFacts } from '../access'
import type { BuilderSource } from '../edit/builder/source'
import { moveToStore } from '../edit/draft'
import { CHECK_LANG, checkLoaded, type QueryProblem } from '../explore/queryCheck'
import { findMetricNames } from '../explore/metricChips'
import { jobsOf, type Target } from '../diagnose'
import { metricOf } from './metricOf'
import { metricLabelsFor } from './metricLabels'
import { pickQuery } from './pickQuery'
import { ATTRIBUTE_NAMES_MAX, attributeNamesFor, isMasked, unfilledOf } from '../explore/exploreAi'
import { clusterWords, drawnOf, factsOf, storeFacts, type ClusterName, type FactList, type Facts } from './facts'
import { levelFit, type Levels } from './levelFit'
import { listsWith, lookFor, lookNotices, namesWith, type Looked } from './lookFor'
import { answerFit } from '../explore/answerLanguage'
import type { QueryStore } from '../explore/completion'
import type { CompletionSource } from '../explore/source'
import { DEFAULT_SUGGESTION_RANGE, SUGGESTION_CACHE_MS, completionSourceFor } from '../explore/useCompletionSource'
import { isExpressionTarget } from '../expressions'
import type { Panel, Query } from '../model'
import type { ObsSources } from '@/utils/obsSources'
import type { Held } from './NotPut'
import { checkUnchecked, queryScope, readNamespaceList, readsNamespace, storeOfSignal, traceNamespaceAttribute, traceNamespaceLeft, type StoreSignal } from './queryScope'
import type { LoadNames } from './AskChoices'
import { postAssist, serverNotices } from './postAssist'
import type { ShownNotice } from './Notices'
import { targetExprs, targetsNote, type TargetsNote } from './targetsNote'
import { estimateInputTokens } from './tokens'
import { keptWhy, moreFacts, type MetricSaid } from './answer/moreFacts'
import type { MetricMeta } from './answer/tree'
import {
  applyActions, changedKeys, mayProposeQueries, requestBody, withKeys,
  type AssistAnswer, type Change, type ReadSummary, type EditorDraft, type RequestInput, type Task, type TransformInfo,
  type ScreenAction,
} from './assist'
import { appliesTo, optionsOf } from '../edit/transforms/transformEdit'
import { explainedUnits } from './analysis/units'

// The panel editor's AI help, one request per press (C7): the hook never asks on its own. An answer's actions fill the
// draft at once, with one undo and the changed fields marked; a question of the model is a form of choices; nothing is
// saved.
//
// The person keeps typing while an answer is awaited, so an answer is applied to the draft as it is when the answer
// arrives, and a field the person changed in the meantime is left as they made it. The undo puts back the AI's own fields
// alone, and a field the person has changed since the AI set it is theirs: its mark goes and the undo leaves it.

/** The scrape targets of the jobs the queries name, as the fix task is told them; a read that fails tells it nothing. */
export async function readTargets(queryClient: Pick<QueryClient, 'fetchQuery'>, cluster: string, exprs: string[]): Promise<TargetsNote[]> {
  if (jobsOf(exprs).length === 0) return []
  try {
    // the same key and minute as the "Why is this empty" button (WhyEmpty.tsx), so a press of both reads the targets once
    const data = await queryClient.fetchQuery({
      queryKey: ['dashboards', 'targets', cluster],
      queryFn: async () => (await client.get<{ available?: boolean; targets?: Target[] }>('/cluster/prometheus/targets', { params: { cluster }, listStatus: false })).data,
      staleTime: 60_000,
    })
    return data.available === false ? [] : targetsNote(data.targets ?? [], exprs)
  } catch {
    return []
  }
}

// what comes with a query and means nothing without it (WITH_QUERY of screen_assist.py)
const WITH_QUERY = ['set_unit', 'set_kind', 'apply_suggestion', 'set_thresholds']

/** What came with a held query, as far as it is of the shape an action has; a query among it is not taken. */
function actionsBeside(list: unknown): ScreenAction[] {
  return (Array.isArray(list) ? list : []).filter((x): x is ScreenAction => !!x && typeof x.id === 'string' && x.id !== 'set_query' && !!x.args && typeof x.args === 'object')
}

export const TOOL_PERMISSION = 'ai.tool.dashboards_assist'
export const READ_PERMISSION ='resource.dashboard.read'

export interface AssistInput {
  cluster: string
  // the dashboard's own cluster setting ("*": the one the viewer picks), for the write grant
  scopeCluster: string
  dashboardId: string
  // what the service says of who may change it
  savedDashboard?: EditFacts
  draft: EditorDraft
  // sets the draft; reads says a query or the time range changed, so the preview reads once
  setDraft: (draft: EditorDraft, reads: boolean) => void
  suggested: string[]
  // what the preview showed: its error words, or that it drew nothing
  error: string
  empty: boolean
  // the lowest and highest value drawn
  drawnValues?: DrawnRange
  shape?: Record<string, unknown>
  source: BuilderSource
  // what the cluster has connected; none: the query tasks are held to nothing
  obs?: ObsSources
  // the source of a metrics store a query names
  sourceFor?: (name: string) => { source: BuilderSource }
  window: { start: number; end: number; step: number } | null
  panel: { title: string; unit: string }
  // the panel as the form now holds it: an explanation says the unit each of its queries is drawn in
  written?: Panel
  // the queries as the preview reads them, with the dashboard's variables and the range's own ($__rate_interval) written
  // in: an explanation reads these, as the panel does, and not the text with its $names
  resolveQueries?: (queries: EditorDraft['form']['queries']) => EditorDraft['form']['queries']
  // the names and types of the tables the transformations work on (and, given a step, that step's counts and output): asked
  // only when a transformation task is pressed, from the answer the panel already read
  transformInfo?: (step?: number) => TransformInfo
  // the zone the dashboard draws times in, and what the preview drew
  timeZone?: string
  drawn?: Facts['drawn']
}

export interface AssistNotice { key: 'namesUnread' | 'namesBudget' | 'namespaceNotListed' | 'namespaceShared' | 'namespaceUnread' | 'namespaceUnchecked' | 'languageUnsure' | 'otherLanguage' | 'clusterMoved' | 'storeMoved' | 'nameTooLong' | 'traceNamespaceLeft' | 'thresholdsScaled'; params: Record<string, string> }

// The query the answer card speaks of: the one query of the panel the AI last wrote, as long as the draft holds it
export interface AnswerCardState {
  ref: string
  store: QueryStore
  query: string
  // the query the change started from
  before?: string
  // the words that asked for it
  said: string
  meta: MetricMeta
  // one more for each query put in: the line the words were typed in is emptied then
  n: number
}

export interface AssistState {
  // the query the AI wrote, for the answer card; none once the draft holds another
  card?: AnswerCardState | null
  // the label names to pick a grouping label from
  labelNames?: (metric?: string) => Promise<string[]>
  // the buttons are shown: ai on, the grants held
  available: boolean
  // the actions that change the draft are allowed (the write grant)
  changes: boolean
  busy: boolean
  say: string
  explanation: string
  // what the server read for the explanation (not what the model said): shown folded under it
  readSummary: ReadSummary | undefined
  // where the explanation's numbers were read, the model and the provider's tokens of the last answer, and the count made before it was sent
  evidence: AssistAnswer['evidence']
  model: string
  usage: AssistAnswer['usage']
  estimate: number | null
  // the last answer's task, so a mark names what was asked
  answered: Task | null
  // the cluster and dashboard the help works on, for a mark on its answer
  cluster: string
  dashboardId: string
  failure: string
  // the fields the AI changed and the person has not changed since
  held: Change[]
  // the draft with the AI's fields put back as they were before it (the AI's own fields alone), for a preview only; none
  // while the AI has changed nothing that is still its own
  original: EditorDraft | null
  asks: AssistAnswer['ask']
  // why the last answer put no query in, and the person's two ways on
  notPut: Held | null
  putQuery: (ref: string, expr: string) => Promise<void>
  // none where the panel's store cannot be changed for the person (more than one query, or no words to ask again)
  searchIn?: (signal: StoreSignal) => void
  answers: Record<string, string>
  tries: number
  dropped: number
  // the first syntax problem of a query proposal this screen refused ('' key = none)
  syntaxRefused: QueryProblem | null
  // what the person should check of the last answer (`dashboards.ai.<key>`)
  notices: AssistNotice[]
  // what the server's code saw of the last answer (Notices.tsx)
  told?: ShownNotice[]
  // the names a question of the model is answered from
  loadNames?: LoadNames
  // `fresh`: asked in a store the panel's query is not of, which is left out with why it failed
  run: (task: Task, text?: string, answers?: Record<string, string>, extra?: { step?: number; fresh?: boolean; refine?: boolean; ref?: string }) => Promise<void>
  choose: (field: string, value: string) => void
  // asks again with the choices made (the model's question answered)
  answer: () => Promise<void>
  undo: () => void
  forget: () => void
}

// facts.REF_MAX of the server: the longest query name a request takes, in characters
const MAX_REF = 64

const detailOf = (err: unknown): string => {
  const e = err as { response?: { data?: { detail?: unknown }; status?: number }; message?: string }
  const detail = e?.response?.data?.detail
  return typeof detail === 'string' && detail ? detail : e?.message || 'failed'
}

const storeKey = (q: Query): string => `${q.store || 'prometheus'}:${q.source ?? ''}`
const storesOf = (d: EditorDraft): string => d.form.queries.map((q) => `${q.refId}:${storeKey(q)}`).join()

/** The queries of `sent` that now read another store, or are gone. */
const movedRefs = (sent: EditorDraft, now: EditorDraft): Set<string> => {
  const stores = new Map(now.form.queries.map((q) => [q.refId, storeKey(q)]))
  return new Set(sent.form.queries.filter((q) => stores.get(q.refId) !== storeKey(q)).map((q) => q.refId))
}

const reads = (keys: Iterable<string>): boolean => [...keys].some((k) => k.startsWith('query:') || k === 'time')

// What `failure` holds when the model's answer was no JSON object the help could read (the parts say it in words)
export const UNREADABLE_ANSWER = 'unreadable_answer'
// and when it was none because the model's reply ended at its length
export const CUT_ANSWER = 'cut_answer'
export const ANSWER_FAILURES: Record<string, string> = { [UNREADABLE_ANSWER]: 'dashboards.ai.unreadable', [CUT_ANSWER]: 'dashboards.ai.answerCut' }

// The held fields the person has not changed since the AI set them (`set`: the draft as the AI left it)
const stillAI = (list: Change[], set: EditorDraft | null, draft: EditorDraft): Change[] => {
  if (!set) return []
  const moved = changedKeys(set, draft)
  return list.filter((c) => !moved.has(c.key))
}

// a notice about one query's filter; `on`: that query as the answer left it
type LevelNotice = ShownNotice & { ref?: string; on?: string }

const queryAs = (draft: EditorDraft, ref: string) => {
  const q = draft.form.queries.find((x) => x.refId === ref)
  return q ? JSON.stringify([q.store || 'prometheus', q.source ?? '', (q.expr ?? '').trim()]) : ''
}

/** Whether the numbers the queries returned are the panel's own: no transformation is on, no expression reads them and no
 *  query is hidden. */
const returnedIsDrawn = (form: EditorDraft['form']) => !form.transforms.some((t) => !t.disabled) && !form.queries.some((q) => q.hide || isExpressionTarget(q))

export function useAssist(i: AssistInput): AssistState {
  const ai = useAIState()
  const queryClient = useQueryClient()
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const matrix = parsePermissions(me.data?.permissions_matrix)
  const key = i.cluster || '*'
  const available = ai === 'on' && !!i.cluster && hasPermission(matrix, TOOL_PERMISSION, key) && hasPermission(matrix, READ_PERMISSION, key)
  const changes = available && changesDashboard(me.data, i.savedDashboard, i.scopeCluster)

  const [busy, setBusy] = useState(false)
  const [say, setSay] = useState('')
  const [explanation, setExplanation] = useState('')
  const [readSummary, setReadSummary] = useState<ReadSummary | undefined>(undefined)
  const [evidence, setEvidence] = useState<AssistAnswer['evidence']>(undefined)
  const [model, setModel] = useState('')
  const [usage, setUsage] = useState<AssistAnswer['usage']>(undefined)
  const [estimate, setEstimate] = useState<number | null>(null)
  const [answered, setAnswered] = useState<Task | null>(null)
  const [failure, setFailure] = useState('')
  const [held, setHeld] = useState<Change[]>([])
  const [asks, setAsks] = useState<AssistAnswer['ask']>([])
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [tries, setTries] = useState(0)
  const [dropped, setDropped] = useState(0)
  const [syntaxRefused, setSyntaxRefused] = useState<QueryProblem | null>(null)
  const [notices, setNotices] = useState<AssistNotice[]>([])
  // `putAs`: the queries the answer put in; a kept name is spoken of only while the query is as it was put in
  const [notPut, setNotPut] = useState<(Held & { putAs?: Record<string, string>; answered?: EditorDraft; movedWaiting?: ReadonlySet<string> }) | null>(null)
  const [told, setTold] = useState<ShownNotice[]>([])
  const [card, setCard] = useState<AnswerCardState | null>(null)
  // the words that made the query last put in, and the queries each sentence was answered with
  const madeBy = useRef<{ query: string; words: string } | null>(null)
  const tried = useRef(new Map<string, string[]>())
  const cardCount = useRef(0)
  const cardRef = useRef<string | undefined>(undefined)
  // a query taken away takes its lists with it: one added later under its name is not the one they are of
  const refIds = new Set(i.draft.form.queries.map((q) => q.refId))
  for (const key of tried.current.keys()) if (!refIds.has((JSON.parse(key) as string[])[4])) tried.current.delete(key)
  // every cluster's name: a name in the person's words may be a cluster's and not a namespace's
  const clusters = useQuery({ queryKey: ['clusters-accessible'], queryFn: () => clustersApi.listClusters(true), enabled: available, retry: false, staleTime: 30_000 })
  const clusterNames = useRef<readonly ClusterName[]>([])
  clusterNames.current = Array.isArray(clusters.data) ? clusters.data : []
  // the grant may arrive, or change, after the press's callback was made
  const grants = useRef<Record<string, string[]> | undefined>(undefined)
  grants.current = me.data?.cluster_namespaces
  // the names a word of the model's found, waiting for the press that asks with them
  const lookedUp = useRef<Looked | null>(null)
  // the count the last answer makes, once a query of it that was held back is put in
  const heldTries = useRef(0)
  // the words to ask again once the panel's query reads another store
  const again = useRef<{ store: string; text: string } | null>(null)
  // a press is one at a time, and this says so at once (the state above reaches a click only after the next render)
  const working = useRef(false)
  const triesNow = useRef(0)
  // the fields the AI changed, as they were before it (the first change of each) and as the AI left them
  const before = useRef<EditorDraft | null>(null)
  const after = useRef<EditorDraft | null>(null)
  const heldNow = useRef<Change[]>([])
  const latest = useRef(i)
  latest.current = i
  // the last press, so the answer to a question of the model asks the same thing again with the choices
  const last = useRef<{ task: Task; text: string; extra?: { step?: number; fresh?: boolean; refine?: boolean; ref?: string } }>({ task: 'adjust', text: '' })

  const live = stillAI(held, after.current, i.draft)

  // an answer's actions on the draft as it is now; `sent` is the draft they were asked of
  // `left` names fields to leave as they are on top of those changed since `sent`
  const apply = useCallback((data: Pick<AssistAnswer, 'actions' | 'dropped'>, sent: EditorDraft, otherLanguage: ReadonlySet<string>, left: ReadonlySet<string> = new Set()) => {
    if (data.actions.length === 0) return undefined
    // the draft as it is now: the person went on while the answer was awaited
    const now = latest.current
    const meanwhile = new Set([...left, ...changedKeys(sent, now.draft)])
    const done = applyActions(now.draft, data.actions, { suggested: now.suggested, skip: meanwhile, otherLanguage })
    if (done.changes.length > 0) {
      const kept = stillAI(heldNow.current, after.current, now.draft)
      const fresh = done.changes.map((c) => c.key).filter((k) => !kept.some((c) => c.key === k))
      before.current = withKeys(before.current ?? now.draft, now.draft, fresh)
      after.current = withKeys(after.current ?? done.draft, done.draft, done.changes.map((c) => c.key))
      const merged = new Map(kept.map((c) => [c.key, c]))
      for (const c of done.changes) merged.set(c.key, { ...c, before: merged.get(c.key)?.before ?? c.before })
      heldNow.current = [...merged.values()]
      setHeld(heldNow.current)
      now.setDraft(done.draft, reads(done.changes.map((c) => c.key)))
    }
    const skipped = done.refused.filter((r) => r.reason === 'edited_meanwhile').length
    if (skipped > 0) setDropped(data.dropped.length + skipped)
    setSyntaxRefused(done.refused.find((r) => r.reason === 'query_syntax')?.detail ?? null)
    return done
  }, [])

  const run = useCallback(async (task: Task, text = '', given: Record<string, string> = {}, extra?: { step?: number; fresh?: boolean; refine?: boolean; ref?: string }) => {
    if (working.current) return
    const looked = lookedUp.current
    lookedUp.current = null
    if ((task === 'fix_query' || task === 'write_query') && !mayProposeQueries(triesNow.current)) return
    working.current = true
    const cur = latest.current
    last.current = { task, text, extra }
    setBusy(true)
    setFailure('')
    setSay('')
    setNotices([])
    setTold([])
    setAsks([])
    setAnswers(given)
    setNotPut(null)
    setExplanation('')
    setReadSummary(undefined)
    setEvidence(undefined)
    setUsage(undefined)
    setEstimate(null)
    setAnswered(null)
    setCard(null)
    try {
      // the names the builder already holds (one kept read each, the editor's budget), never a value: the metrics, and the
      // label names of the metric the panel's query reads
      const explain = task === 'explain_panel'
      // the two transformation tasks work on tables the panel has already read: no store is asked, no metric names listed
      const onTables = task === 'write_transform' || task === 'explain_transform'
      // metric names are a metric store's; a log or trace store is told its own label or attribute names, those of the
      // first query that is not hidden (pickQuery)
      const asked = cur.draft.form.queries.filter((q) => !isExpressionTarget(q))
      const storeOf = (q?: Query) => q?.store || 'prometheus'
      const hasMetrics = asked.length === 0 || asked.some((q) => storeOf(q) === 'prometheus')
      const head = asked.find((q) => !q.hide) ?? asked[0]
      const lead = explain || onTables ? 'prometheus' : storeOf(head)
      const metric = explain || onTables ? '' : metricOf(cur.draft.form.queries)
      let names: string[] = []
      let namesCut = false
      const notes: AssistNotice[] = []
      // a list that was not read is said, once for each reason
      const unread = (failed: string | undefined) => {
        const key = failed === 'budget' ? 'namesBudget' : 'namesUnread'
        if (failed && !notes.some((n) => n.key === key)) notes.push({ key, params: { reason: failed } })
      }
      // a query whose name is past what a request takes is not sent, so a press about it asks nothing
      const pressed = asked.find((q) => q.refId === extra?.ref) ?? head
      if ((task === 'fix_query' || task === 'write_query') && pressed && [...pressed.refId].length > MAX_REF) {
        setNotices([{ key: 'nameTooLong', params: {} }])
        return
      }
      const writes = task === 'fix_query' || task === 'write_query' || task === 'adjust'
      // the namespace list is read beside the names
      // the namespace label sent is a log store's where the panel reads one: a trace store's is another name
      const labelStore = (asked.find((q) => ['loki', 'victorialogs'].includes(storeOf(q)))?.store ?? lead) as QueryStore
      const scoped = writes && cur.obs ? queryScope(queryClient, cur.cluster, cur.obs, lead as QueryStore, labelStore) : undefined
      const traceAttribute = (store: string) => (cur.obs ? traceNamespaceAttribute(cur.obs, store as QueryStore) : undefined)
      // a query that reads a metrics store registered by name gets that store's names (one named by a variable: the
      // default store's); what the AI reads is counted apart from the builder's budget
      const reader = (q?: Query) => {
        const from = q?.source && !q.source.includes('$') && cur.sourceFor ? cur.sourceFor(q.source).source : cur.source
        return from.forAI?.() ?? from
      }
      // the query the metric names go with
      const measured = pickQuery(asked, ['prometheus'])
      const namesOf = (q?: Query) => async (word: string, first?: string[]) => {
        const r = await (first ? reader(q).metrics(word, first) : reader(q).metrics(word))
        return {
          names: r.items.map((m) => m.name), truncated: r.truncated || !!r.warnings?.length, failed: r.failed, missing: r.missing, namespaces: r.namespaces, ...(r.inside ? { inside: r.inside } : {}),
          info: r.items.filter((m) => m.type || m.unit || m.help),
        }
      }
      const storeFor = (q: Query, range = DEFAULT_SUGGESTION_RANGE) => {
        return completionSourceFor({
          store: storeOf(q) as QueryStore, cluster: cur.cluster, source: q.source && !q.source.includes('$') ? q.source : undefined, ...range,
          // presses within a minute ask the same names, so they are read once
          now: Math.floor(Date.now() / SUGGESTION_CACHE_MS) * SUGGESTION_CACHE_MS,
          read: (key, read) => queryClient.fetchQuery({ queryKey: key, queryFn: read, staleTime: SUGGESTION_CACHE_MS }),
        })
      }
      // the levels are a log store's: of the query the press names (none when that one is no log query), else the panel's
      // log query. Read beside the names, so it adds no wait
      const named = asked.find((q) => q.refId === extra?.ref)
      const logStores = ['loki', 'victorialogs']
      const logQ = !writes ? undefined : named ? (logStores.includes(storeOf(named)) ? named : undefined) : pickQuery(asked, logStores)
      // the lines of the range the panel shows, not of the last hour
      const levelStore: CompletionSource | undefined = logQ ? storeFor(logQ, cur.draft.time) : undefined
      const levelsRead = levelStore?.levels?.().catch((err): Levels => ({ lines: 0, with_level: 0, name: '', kind: '', values: [], metadata_names: [], filters: {}, text_filters: {}, unclassified: [], failed: (err as Error).message || 'failed' }))
      const state = (missing?: boolean, failed?: string, held?: number) => (missing ? 'none' as const : failed && !held ? 'failed' as const : 'ok' as const)
      let lists: FactList[] = []
      let metricInfo: MetricSaid[] = []
      let metricsMissing = false
      let ownNamespaces: string[] | undefined
      const ref = head?.refId
      if (!explain && !onTables && hasMetrics) {
        const found = await findMetricNames(namesOf(measured), text || metric.replace(/[_:]/g, ' '), { namespaces: (await scoped)?.namespaces, clusters: clusterWords(clusterNames.current) })
        unread(found.missing ? undefined : found.failed)
        namesCut = found.cut
        names = found.names
        metricInfo = found.info ?? []
        metricsMissing = !!found.missing
        ownNamespaces = found.namespaces
        lists.push({ of: 'metrics', ref: measured?.refId, state: state(found.missing, found.failed, found.names.length), cut: found.cut, looked_for: found.words })
      }
      const info = onTables ? cur.transformInfo?.(extra?.step) : undefined
      // the label names on the metrics of one query: the card's on its fix, else the first metric query shown, whatever
      // language stands first. Read beside the levels and the lead store's names
      const labelled = named && storeOf(named) === 'prometheus' ? named : measured
      const beside = !!labelled && !!measured && storeKey(labelled) === storeKey(measured)
      const metricLabels = !explain && !onTables && (labelled ? !(beside && metricsMissing) : asked.length === 0) ? metricLabelsFor(async (m) => {
        const r = await reader(labelled).labelNames(m)
        return { names: r.items, truncated: r.truncated || !!r.warnings?.length, failed: r.failed }
      }, labelled ? metricOf([{ ...labelled, hide: false }]) : '', labelled && !beside ? [] : names, text.trim() || `${labelled?.expr ?? ''} ${cur.error}`, (!labelled || beside) && namesCut) : undefined
      let labels: string[] = []
      const logs = lead === 'loki' || lead === 'victorialogs'
      const leadStore = logs || lead === 'tempo' ? storeFor(head!) : undefined
      if (leadStore) {
        // a fix is often pressed with no words: the query and why it failed rank the names then
        const read = await attributeNamesFor(leadStore, text.trim() || `${head!.expr ?? ''} ${cur.error}`, traceAttribute(lead))
        labels = read.names
        unread(read.missing ? undefined : read.failed)
        lists.push({ of: 'labels', ref, state: state(read.missing, read.failed, read.held ?? read.names.length), cut: read.cut })
      }
      const metricRead = await metricLabels
      if (metricRead) {
        unread(metricRead.failed)
        // the body's names are the first query's; another query's stand in a list of its own
        const first = labelled?.refId === ref
        if (first) labels = metricRead.names
        // a whole list needs no word: its names are in the body
        if (!first || metricRead.failed || metricRead.cut) {
          lists.push({ of: 'labels', ref: labelled?.refId, state: state(false, metricRead.failed, metricRead.names.length), cut: metricRead.cut, ...(first ? {} : { names: metricRead.names }) })
        }
      }
      // the list of the log query's metadata names stands before those of the other queries
      const at = lists.length
      // the names of the panel's other queries that read another store, at most three of them
      if (writes) {
        const seen = new Set([...(head ? [head] : []), ...(measured ? [measured] : [])].map(storeKey))
        const others = asked.filter((q) => !seen.has(storeKey(q)) && !!seen.add(storeKey(q))).slice(0, 3)
        lists.push(...await Promise.all(others.map(async (q): Promise<FactList> => {
          const words = text.trim() || q.expr || ''
          if (storeOf(q) === 'prometheus') {
            const found = await findMetricNames(namesOf(q), words, { clusters: clusterWords(clusterNames.current), limit: ATTRIBUTE_NAMES_MAX })
            return { of: 'metrics', ref: q.refId, state: state(found.missing, found.failed, found.names.length), cut: found.cut, names: found.names }
          }
          const read = await attributeNamesFor(storeFor(q), words, traceAttribute(storeOf(q)))
          return { of: 'labels', ref: q.refId, state: state(read.missing, read.failed, read.held ?? read.names.length), cut: read.cut, names: read.names }
        })))
      }
      const levels = await levelsRead
      if (levels?.metadata_names.length) lists.splice(at, 0, { of: 'metadata', ref: logQ!.refId, state: 'ok', names: levels.metadata_names })
      if (looked) {
        // the body's names are of one query each; what was found for another stays in its own list
        names = namesWith(names, looked, 'metrics', 200, measured?.refId)
        labels = namesWith(labels, looked, 'labels', ATTRIBUTE_NAMES_MAX, ref)
        lists = listsWith(lists, looked)
      }
      const shownQueries = explain && cur.resolveQueries ? cur.resolveQueries(cur.draft.form.queries) : cur.draft.form.queries
      const queries = extra?.fresh ? shownQueries.map((q) => (isExpressionTarget(q) ? q : { ...q, expr: '' })) : shownQueries
      // a fix reads the scrape targets of the jobs the queries name once (the check of "Why is this empty"), so a down target is told first
      // the queries as the panel sends them (variables written in), as the "Why is this empty" check reads them
      const targets = task === 'fix_query' ? await readTargets(queryClient, cur.cluster, targetExprs(cur.draft.form.queries, cur.resolveQueries)) : []
      // an explanation is told the unit each shown query is drawn in, as on the view
      const told = explain && cur.written
        ? explainedUnits({ ...cur.written, queries: cur.draft.form.queries }, queries, cur.panel.title, cur.draft.form.unit)
        : { title: cur.panel.title, unit: cur.draft.form.unit }
      const input: RequestInput = {
        task, text, answers: given, metrics: names, labels, window: cur.window, dashboardId: cur.dashboardId, tries: triesNow.current, lang: uiLang(),
        time: cur.draft.time,
        panel: {
          kind: cur.draft.form.kind, title: told.title, unit: told.unit, queries,
          thresholds: cur.draft.form.thresholds ? cur.draft.form.steps : [], suggested: cur.suggested, error: extra?.fresh ? '' : cur.error, empty: !extra?.fresh && cur.empty, shape: cur.shape, options: cur.draft.form.options, targets,
          ...(onTables ? {
            transforms: cur.draft.form.transforms.map((t) => ({ id: t.id, options: optionsOf(t) ?? {}, disabled: t.disabled, applyTo: appliesTo(t) })),
            transformInput: info?.input ?? [],
            transformStep: info?.step,
          } : {}),
        },
      }
      const scope = await scoped
      // the query the press is about: the answer card's on its fix, else the panel's first
      const subject = asked.find((q) => q.refId === extra?.ref) ?? head
      const screenFacts = onTables ? undefined : factsOf({
        timeZone: cur.timeZone ?? '', text, cluster: cur.cluster, clusters: clusterNames.current, stores: storeFacts(cur.obs), lists,
        // with several queries the model is told which one the levels are of
        levels: levels && asked.length > 1 ? { ...levels, ref: logQ!.refId } : levels,
        result: writes && !extra?.fresh && cur.empty && subject ? { ref: subject.refId, rows: 0 } : undefined, drawn: extra?.fresh || cur.empty ? undefined : drawnOf(cur.drawn && { ...cur.drawn, ...(returnedIsDrawn(cur.draft.form) ? cur.drawnValues : {}) }),
      })
      // what the writing tasks are told beside it: the metrics' kinds and help, what made the query and what was turned down
      const first = subject?.expr ?? ''
      const sentExpr = subject && cur.resolveQueries ? cur.resolveQueries([subject])[0]?.expr ?? first : first
      // the queries turned down are of one cluster and store: the same words elsewhere ask for another query
      // a list is of one query of the panel, so another of the same store is told none of it, whatever text both hold
      const triedOf = (store: string, source = '', ref = '') => JSON.stringify([cur.cluster, store, source, text, ref])
      const triedKey = triedOf(storeOf(subject), subject?.source, subject?.refId)
      let why = !extra?.fresh && cur.empty ? keptWhy(queryClient, cur.cluster, sentExpr.trim(), { source: subject?.source ?? '', fromMs: cur.window ? cur.window.start * 1000 : undefined, toMs: cur.window ? cur.window.end * 1000 : undefined }) : ''
      // without a press of "Why is it empty?", a fix reads which filter value the store does not have
      if (!why && task === 'fix_query' && !extra?.fresh && cur.empty && subject && ['prometheus', 'loki'].includes(storeOf(subject))) why = await emptyValuesWhy(storeFor(subject, cur.draft.time), first)
      const facts = screenFacts && (task === 'fix_query' || task === 'write_query') ? moreFacts(screenFacts, {
        names, info: metricInfo,
        // a refinement and a fix always say it, empty when the words are not known; a new query does not
        madeFrom: task === 'fix_query' || extra?.refine ? (madeBy.current?.query === first ? madeBy.current.words : '') : undefined,
        tried: tried.current.get(triedKey)?.filter((q) => extra?.fresh || q !== first),
        why: why || undefined,
      }) : screenFacts
      // label_names are the first query's unless that one is hidden: then the server is told whose they are
      const said = facts && writes && head && head !== asked[0] ? { ...facts, labels_of: head.refId } : facts
      const body = { ...requestBody(input), ...scope, ...(said ? { facts: said } : {}) }
      // the namespace names are checked by the server and are no input of the model
      setEstimate(estimateInputTokens({ ...body, namespaces: undefined }))
      const data = await postAssist(body, { cluster: cur.cluster })
      // an answer asked of another cluster is dropped: it speaks of what is no longer shown
      if (latest.current.cluster !== cur.cluster) {
        setNotices([{ key: 'clusterMoved', params: {} }])
        return
      }
      // of a query that reads another store by now, nothing the answer says is used
      const moved = movedRefs(cur.draft, latest.current.draft)
      const still = <T,>(list: T[] | undefined, ref: (item: T) => unknown): T[] => (list ?? []).filter((x) => !moved.has(String(ref(x))))
      const actions = data.actions.filter((x) => x.id !== 'set_query' || !moved.has(String(x.args.ref_id)))
      let heldQueries = still(data.namespace_held, (q) => q.ref_id)
      const keptQueries = still(data.namespace_kept, (q) => q.ref_id)
      const otherStore = moved.size === 0 ? data.store : undefined
      if (actions.length < data.actions.length || heldQueries.length < (data.namespace_held?.length ?? 0) || otherStore !== data.store) notes.push({ key: 'storeMoved', params: {} })
      setEvidence(data.evidence)
      setUsage(data.usage)
      setModel(data.model ?? '')
      setAnswered(task)
      // a query held back says so on its own, not as a dropped change
      const dropped = data.dropped.filter((d) => d.reason !== 'namespace_not_listed')
      setDropped(dropped.length)
      setSyntaxRefused(null)
      // the queries the answer writes, judged in their stores' languages before any reaches the draft
      const otherLanguage = new Set<string>()
      const storeAt = (ref: unknown) => {
        const target = cur.draft.form.queries.find((q) => q.refId === ref)
        return target && !isExpressionTarget(target) ? storeOf(target) : ''
      }
      for (const action of actions) {
        if (action.id !== 'set_query' || typeof action.args.expr !== 'string') continue
        const store = storeAt(action.args.ref_id)
        if (!(store in CHECK_LANG)) continue
        const fit = await answerFit(store as QueryStore, action.args.expr)
        if (fit === 'other') otherLanguage.add(String(action.args.ref_id))
        // a query the draft refuses for its syntax is not there to check
        else if (fit === 'unsure' && !checkLoaded(store as QueryStore, action.args.expr.trim())?.length) notes.push({ key: 'languageUnsure', params: {} })
      }
      // a held query of another language is not offered either
      const fits = await Promise.all(heldQueries.map(async (q) => {
        const store = storeAt(q.ref_id)
        return store in CHECK_LANG ? answerFit(store as QueryStore, q.expr) : 'ok'
      }))
      const otherHeld = fits.includes('other')
      heldQueries = heldQueries.filter((_, n) => fits[n] !== 'other')
      if (otherLanguage.size > 0 || otherHeld) notes.push({ key: 'otherLanguage', params: {} })
      // a query with a name in angle brackets is not put in unasked; unless the name is a masked value the person may put it in
      const known = `${cur.draft.form.queries.map((q) => (isExpressionTarget(q) ? '' : q.expr ?? '')).join('\n')}\n${text}`
      const fill: NonNullable<Held['fill']> = []
      const ready = actions.filter((x) => {
        if (x.id !== 'set_query' || typeof x.args.expr !== 'string' || otherLanguage.has(String(x.args.ref_id))) return true
        const names = unfilledOf({ ...data, actions: [x] }, known)
        if (names.length === 0 || names.some(isMasked)) return true
        fill.push({ ref_id: String(x.args.ref_id), names, expr: x.args.expr.trim() })
        return false
      })
      // where no query goes in now, what came with the waiting one waits for the press too
      const waits = fill.length > 0 && !ready.some((x) => x.id === 'set_query')
      const putIn = waits ? ready.filter((x) => !WITH_QUERY.includes(x.id)) : ready
      if (waits) for (const q of fill) q.with = ready.filter((x) => WITH_QUERY.includes(x.id))
      setNotices(notes)
      setTold([
        ...serverNotices(data),
        ...(metricsMissing ? [{ id: 'no_store' }] : []),
        ...(ownNamespaces ? [{ id: 'own_namespaces', args: { names: ownNamespaces } }] : []),
      ])
      if (data.invalid) {
        setFailure(data.cut ? CUT_ANSWER : UNREADABLE_ANSWER)
        return
      }
      if (explain || task === 'explain_transform') {
        // a model that was asked and wrote no text leaves no empty panel behind
        if (!data.say && data.model) setFailure(UNREADABLE_ANSWER)
        setExplanation(data.say)
        setReadSummary(data.summary)
        return
      }
      // the level filter of that log query is held to what the lines of its selector carry
      const levelNotices: LevelNotice[] = []
      let fitted = putIn
      // a fix asked of a metric query's card read no levels: when the answer writes a log query all the same, that
      // query's are read now
      let fitQ = logQ
      let fitLevels = levels
      let fitStore = levelStore
      if (!fitQ && writes) {
        fitQ = asked.find((q) => logStores.includes(storeOf(q)) && putIn.some((x) => x.id === 'set_query' && x.args.ref_id === q.refId))
        fitStore = fitQ ? storeFor(fitQ, cur.draft.time) : undefined
        fitLevels = await fitStore?.levels?.().catch(() => undefined)
      }
      if (fitLevels && fitStore?.levels && fitQ) {
        const readLevels = fitStore.levels
        const known = fitLevels
        const of = fitQ
        // the lines of the query as the panel sends it; of one that is not sent nothing is known
        const read = async (expr: string) => {
          const sent = cur.resolveQueries ? cur.resolveQueries([{ ...of, expr }])[0].expr ?? '' : expr
          return sent.trim() && !/\$\{?\w/.test(sent) ? readLevels(sent) : undefined
        }
        fitted = await Promise.all(putIn.map(async (x) => {
          if (x.id !== 'set_query' || typeof x.args.expr !== 'string' || x.args.ref_id !== of.refId) return x
          const fit = await levelFit({ levels: known, query: x.args.expr, store: storeOf(of) as 'loki' | 'victorialogs', read })
          levelNotices.push(...fit.notices.map((n): LevelNotice => ({
            id: n.id, args: n.args, ref: of.refId,
            ...(n.action ? { action: { id: n.action.id, run: () => { void putQueryNow.current(String(x.args.ref_id), n.action!.query); setTold((now) => now.filter((m) => m.id !== n.id)) } } } : {}),
          })))
          return { ...x, args: { ...x.args, expr: fit.query } }
        }))
      }
      // the levels may have been read for this answer: it is dropped if another cluster is shown by now
      if (latest.current.cluster !== cur.cluster) return
      setSay(data.say)
      setAsks(data.ask)
      const put = actions.some((x) => x.id === 'set_query')
      // the sentence of an answer that was held back speaks of a query that is not there
      if (data.namespace_held || (data.store && !put)) setSay('')
      // of a shared metrics store a name may be another cluster's: said of the metric queries, wherever they stand
      const sharedOf = (ref: unknown) => !!cur.obs?.metrics.shared && storeAt(ref) === 'prometheus'
      const shared = heldQueries.some((q) => sharedOf(q.ref_id))
      if (data.namespace_unchecked) {
        const { missing, unknown } = await checkUnchecked(queryClient, cur.cluster, data.namespace_unchecked)
        if (unknown.length > 0) notes.push(scope?.namespaces ? { key: 'namespaceUnchecked', params: { name: unknown.join(', ') } } : { key: 'namespaceUnread', params: {} })
        if (missing.length > 0) notes.push({ key: 'namespaceNotListed', params: { name: missing.join(', ') } })
        if (missing.length > 0 && actions.some((x) => x.id === 'set_query' && sharedOf(x.args.ref_id))) notes.push({ key: 'namespaceShared', params: {} })
      } else if (scope && (!scope.namespaces || data.without?.includes('namespaces')) && putIn.some((x) => x.id === 'set_query' && readsNamespace(String(x.args.expr), cur.obs?.logs.names.namespace))) notes.push({ key: 'namespaceUnread', params: {} })
      // a trace query without the namespace the words name is said, never left for the person to find
      const left = putIn.flatMap((x) => (x.id === 'set_query' && storeAt(x.args.ref_id) === 'tempo'
        ? traceNamespaceLeft([text, ...Object.values(given)].join(' '), scope?.namespaces, String(x.args.expr), traceAttribute('tempo'), grants.current?.[cur.cluster])
        : []))
      if (left.length > 0) notes.push({ key: 'traceNamespaceLeft', params: { name: [...new Set(left)].join(', ') } })
      const scaled = asFractions(fitted, { unit: cur.draft.form.unit, words: text })
      if (scaled.from.length > 0) notes.push({ key: 'thresholdsScaled', params: { from: scaled.from.join(', '), to: scaled.to.join(', ') } })
      setNotices([...notes])
      // what the person changed while the answer was awaited: a query picked later leaves it too
      const movedWaiting = changedKeys(cur.draft, latest.current.draft)
      const done = apply({ actions: scaled.actions, dropped }, cur.draft, otherLanguage)
      // the draft as the answer left it, before anything more is read: what changes from here on is the person's
      const answeredAs = done?.draft ?? latest.current.draft
      const wrote = !!done?.changes.some((c) => c.key.startsWith('query:'))
      const change = done?.changes.find((c) => c.key.startsWith('query:'))
      if (change) {
        const at = change.key.slice(6)
        const written = done!.draft.form.queries.find((q) => q.refId === at)
        if (written?.expr) {
          const store = (written.store || 'prometheus') as QueryStore
          const before = extra?.fresh ? undefined : cur.draft.form.queries.find((q) => q.refId === at)?.expr
          // kept for the query the answer wrote into, and for the one this press was about
          const expr = written.expr
          for (const key of new Set([triedKey, triedOf(store, written.source, at)])) tried.current.set(key, [...new Set((tried.current.get(key) ?? []).filter((q) => q !== expr)), expr].slice(-3))
          // a fix asked without words keeps those that made the query it corrects
          const words = text || (madeBy.current?.query === cur.draft.form.queries.find((q) => q.refId === at)?.expr ? madeBy.current?.words ?? '' : '')
          madeBy.current = words ? { query: written.expr, words } : null
          cardCount.current += 1
          setCard({ ref: at, store, query: written.expr, said: words, n: cardCount.current, meta: Object.fromEntries(metricInfo.map((m) => [m.name, { type: m.type }])), ...(before?.trim() ? { before } : {}) })
        }
      }
      // a query counts once it is in the panel: one held back counts when the person puts it in
      heldTries.current = data.tries
      if (wrote) {
        triesNow.current = data.tries
        setTries(data.tries)
      }
      // the sentence of an answer whose query was not put in speaks of a query that is not there
      const queried = data.actions.some((x) => x.id === 'set_query') || data.dropped.some((d) => d.id === 'set_query')
      if ((!wrote && queried) || (!done?.changes.length && data.actions.length + data.dropped.length > 0)) setSay('')
      // and of one the screen refused a part of: the server's own dropped changes are its to say
      if (done?.refused.length) {
        setSay('')
        const id = done.changes.length ? 'part_dropped' : 'nothing_changed'
        setTold((now) => (now.some((n) => n.id === id) ? now : [...now, { id }]))
      }
      // a button stands while the query is as the answer left it, and none over a query edited while it was awaited
      if (levelNotices.length > 0) setTold((now) => [...now, ...levelNotices.map((n): LevelNotice => ({ ...n, on: movedWaiting.has(`query:${n.ref}`) ? '' : queryAs(answeredAs, n.ref!) }))])
      // the model asks for more names of a cut list: they are read now, and asking again is the person's press
      const found = await lookFor(data.look_for, lists, async (w) => {
        const q = asked.find((x) => x.refId === w.ref)
        if (w.list === 'metrics') return namesOf(q)(w.word)
        if (q && storeOf(q) === 'prometheus') {
          // the names sent are those of a few metrics: the word is looked for among every one
          const read = await reader(q).labelNames('')
          return { names: read.items, truncated: read.truncated, failed: read.failed }
        }
        return q ? await storeFor(q).attributeRead?.() ?? { names: [] } : { names: [] }
      }, { metrics: names, labels })
      if (latest.current.cluster !== cur.cluster) return
      const offered = lookNotices(found).map((n): ShownNotice => (
        n.id.startsWith('names_found') ? { ...n, action: { id: 'useNames', run: () => { lookedUp.current = found; void runNow.current(task, text, given, extra) } } } : n
      ))
      if (offered.length > 0) setTold((now) => [...now, ...offered.filter((n) => n.id !== 'list_cut' || !now.some((m) => m.id === 'list_cut'))])
      // an answer that proposed nothing and asks nothing, whatever its sentence says it did or will do
      else if (data.actions.length + data.dropped.length === 0 && !data.ask?.length && !data.namespace_held && !data.namespace_kept && !data.store) {
        setTold((now) => [...now, { id: 'nothing_done' }])
      }
      // thresholds far above what is drawn are offered as fractions, not changed; a threshold edited since stays
      const offer = scaled.from.length === 0 ? offeredFractions(scaled.actions, { unit: cur.draft.form.unit, range: cur.drawnValues }) : undefined
      if (offer && done?.changes.some((c) => c.key === 'thresholds')) {
        const notice: ShownNotice = { id: 'thresholds_far', args: { from: offer.from.join(', '), to: offer.to.join(', '), max: String(Number(offer.max.toPrecision(3))) } }
        notice.action = { id: 'asFractions', run: () => { apply({ actions: [offer.action], dropped: [] }, answeredAs, new Set()); setTold((now) => now.filter((n) => n.id !== 'thresholds_far')) } }
        setTold((now) => [...now, notice])
      }
      // a change of the panel that proposes no query read no names to speak of
      if (namesCut && !wrote && (task !== 'adjust' || queried)) setTold((now) => (now.some((n) => n.id === 'list_cut') ? now : [...now, { id: 'list_cut' }]))
      // a name is said to be kept only of a query the draft now holds
      const putAs: Record<string, string> = {}
      const inBox = keptQueries.filter((k) => actions.some((x) => {
        if (x.id !== 'set_query' || x.args.ref_id !== k.ref_id) return false
        const expr = done?.draft.form.queries.find((q) => q.refId === k.ref_id)?.expr
        if (expr?.trim() !== String(x.args.expr).trim()) return false
        putAs[k.ref_id] = expr
        return true
      }))
      const elsewhere = still(data.namespace_elsewhere, (q) => q.ref_id).filter((q) => {
        const expr = done?.draft.form.queries.find((x) => x.refId === q.ref_id)?.expr
        if (expr?.trim() !== q.was.trim()) return false
        putAs[q.ref_id] = expr
        return true
      })
      // a fix of a query that found nothing: a filter's value the store does not have is named, with those it has
      const values: ValueOffer[] = task === 'fix_query' && cur.empty
        ? (await Promise.all(asked.filter((q) => ['prometheus', 'loki'].includes(storeOf(q)) && (!extra?.ref || q.refId === extra.ref)).slice(0, 2).map(async (q) => {
          const expr = answeredAs.form.queries.find((x) => x.refId === q.refId)?.expr ?? ''
          return offerValues(storeFor(q, cur.draft.time), q.refId, expr).catch(() => [])
        }))).flat()
        : []
      if (latest.current.cluster !== cur.cluster) return
      if (otherStore || heldQueries.length > 0 || inBox.length > 0 || fill.length > 0 || elsewhere.length > 0 || values.length > 0) {
        setNotPut({ namespaces: heldQueries, fill, kept: inBox, elsewhere, values, store: otherStore, put, shared, putAs, labelled: cur.draft.form.queries.length > 1, answered: answeredAs, movedWaiting })
      }
    } catch (err) {
      setFailure(detailOf(err))
    } finally {
      working.current = false
      setBusy(false)
    }
  }, [queryClient, apply])
  const runNow = useRef(run)
  runNow.current = run

  const choose = useCallback((field: string, value: string) => setAnswers((a) => ({ ...a, [field]: value })), [])
  const answer = useCallback(() => run(last.current.task, last.current.text, answers, last.current.extra), [run, answers])
  // the query the person picked after all, put in as the answer's would have been (its syntax checked, one undo)
  const putQuery = useCallback(async (ref: string, expr: string) => {
    const rest = notPut?.namespaces?.filter((q) => q.ref_id !== ref) ?? []
    const fill = notPut?.fill?.filter((q) => q.ref_id !== ref) ?? []
    const kept = notPut?.kept?.filter((q) => q.ref_id !== ref) ?? []
    const elsewhere = notPut?.elsewhere?.filter((q) => q.ref_id !== ref) ?? []
    const values = notPut?.values?.filter((q) => q.ref_id !== ref) ?? []
    const came = actionsBeside((notPut?.namespaces?.find((q) => q.ref_id === ref) ?? notPut?.fill?.find((q) => q.ref_id === ref))?.with)
    // a field changed by hand since the press stays; the picked query's own box is what the pick replaces
    const own = [`query:${ref}`, `expr:${ref}`]
    const sent = notPut?.answered ?? latest.current.draft
    const moved = new Set([...(notPut?.movedWaiting ?? []), ...changedKeys(sent, latest.current.draft)].filter((k) => !own.includes(k)))
    const done = apply({ actions: [{ id: 'set_query', args: { ref_id: ref, expr } }, ...came], dropped: [] }, latest.current.draft, new Set(), moved)
    if (came.length > 0 && done?.changes.length) for (const q of [...rest, ...fill]) delete q.with
    const wrote = !!done?.changes.some((c) => c.key.startsWith('query:'))
    // the card speaks of the query as it is now in the draft
    if (wrote) {
      // a correction of the card's query keeps the words that made it
      if (card?.ref === ref) madeBy.current = card.said ? { query: expr, words: card.said } : null
      setCard((c) => (c && c.ref === ref ? { ...c, query: expr, before: undefined } : c))
    }
    // a query the draft refused stays offered
    if (wrote || !done?.refused.length) setNotPut(rest.length + fill.length + kept.length + elsewhere.length + values.length > 0 || notPut?.store ? { ...notPut, namespaces: rest, fill, kept, elsewhere, values, put: true } : null)
    if (wrote) {
      triesNow.current = heldTries.current
      setTries(heldTries.current)
    }
  }, [notPut, apply, card])

  const putQueryNow = useRef(putQuery)
  putQueryNow.current = putQuery

  const loadNames = useCallback<LoadNames>(async (field, typed) => {
    const now = latest.current
    if (field === 'metric') {
      // the names are those of the store the metric query reads, as the press's are
      const store = pickQuery(now.draft.form.queries.filter((q) => !isExpressionTarget(q)), ['prometheus'])?.source
      const from = store && !store.includes('$') && now.sourceFor ? now.sourceFor(store).source : now.source
      const found = await (from.forAI?.() ?? from).metrics(typed)
      return { items: found.items.map((m) => m.name), truncated: found.truncated, failed: found.failed }
    }
    const all = await readNamespaceList(queryClient, now.cluster)
    const found = all.filter((n) => n.includes(typed))
    return { items: found.slice(0, 200), truncated: found.length > 200 }
  }, [queryClient])

  const only = i.draft.form.queries.length === 1 ? i.draft.form.queries[0] : undefined
  const searchIn = only && !isExpressionTarget(only) && i.obs && last.current.text.trim() && mayProposeQueries(tries)
    ? (signal: StoreSignal) => {
      const next = storeOfSignal(latest.current.obs as ObsSources, signal)
      const now = latest.current
      if (!next || next === (now.draft.form.queries[0]?.store || 'prometheus')) return
      again.current = { store: next, text: last.current.text }
      setNotPut(null)
      now.setDraft({ ...now.draft, form: { ...now.draft.form, queries: now.draft.form.queries.map((q) => moveToStore(q, next).query) } }, true)
    }
    : undefined
  // asked once the draft reads the new store
  const reads0 = i.draft.form.queries[0]?.store || 'prometheus'
  useEffect(() => {
    const next = again.current
    if (!next || next.store !== reads0) return
    again.current = null
    void run('write_query', next.text, {}, { fresh: true })
  }, [reads0, run])

  // what was held or kept goes with the cluster, or with its own query's store: a query added leaves it
  const askedOf = `${i.cluster} ${storesOf(i.draft)}`
  const was = useRef({ cluster: i.cluster, draft: i.draft })
  useEffect(() => {
    const before = was.current
    const now = latest.current
    was.current = { cluster: now.cluster, draft: now.draft }
    if (before.cluster !== now.cluster) {
      // what was found and said was of the cluster before
      setTold([])
      setCard(null)
      return setNotPut(null)
    }
    const moved = movedRefs(before.draft, now.draft)
    if (moved.size === 0) return
    setNotPut((held) => {
      if (!held) return held
      const namespaces = held.namespaces?.filter((q) => !moved.has(q.ref_id)) ?? []
      const fill = held.fill?.filter((q) => !moved.has(q.ref_id)) ?? []
      const kept = held.kept?.filter((q) => !moved.has(q.ref_id)) ?? []
      const elsewhere = held.elsewhere?.filter((q) => !moved.has(q.ref_id)) ?? []
      const values = held.values?.filter((q) => !moved.has(q.ref_id)) ?? []
      return namespaces.length + fill.length + kept.length + elsewhere.length + values.length > 0 ? { ...held, namespaces, fill, kept, elsewhere, values, store: undefined } : null
    })
  }, [askedOf])
  // of a query the person has edited since, nothing is said to be kept; another label or value is offered only while it
  // stands as it was, the other label only while it returns nothing
  const queryNow = (ref: string) => i.draft.form.queries.find((q) => q.refId === ref)?.expr
  const shownNotPut = ((): Held | null => {
    if (!notPut) return null
    const kept = notPut.kept?.filter((k) => queryNow(k.ref_id) === notPut.putAs?.[k.ref_id])
    const elsewhere = i.empty ? notPut.elsewhere?.filter((e) => queryNow(e.ref_id) === notPut.putAs?.[e.ref_id]) : []
    const values = notPut.values?.filter((v) => queryNow(v.ref_id) === v.was)
    const left = [notPut.namespaces, notPut.fill, kept, elsewhere, values].some((list) => list?.length)
    return left || notPut.store ? { ...notPut, kept, elsewhere, values } : null
  })()

  const forget = useCallback(() => { before.current = null; after.current = null; heldNow.current = []; setHeld([]) }, [])
  const undo = useCallback(() => {
    const was = before.current
    if (!was) return
    const now = latest.current
    const mine = stillAI(heldNow.current, after.current, now.draft).map((c) => c.key)
    before.current = null
    after.current = null
    heldNow.current = []
    setHeld([])
    // what was said of the answer's query goes with it
    setSay('')
    setNotices([])
    setTold([])
    setNotPut(null)
    setCard(null)
    if (mine.length > 0) now.setDraft(withKeys(now.draft, was, mine), reads(mine))
  }, [])

  const original = live.length > 0 && before.current ? withKeys(i.draft, before.current, live.map((c) => c.key)) : null

  // the label names the store holds, read at the person's press (the builder's kept reads)
  const labelNames = useCallback(async (metric?: string): Promise<string[]> => {
    const now = latest.current
    const q = now.draft.form.queries.find((x) => x.refId === cardRef.current)
    const store = q?.store || 'prometheus'
    if (store === 'prometheus') {
      const from = q?.source && !q.source.includes('$') && now.sourceFor ? now.sourceFor(q.source).source : now.source
      return metric ? (await (from.forAI?.() ?? from).labelNames(metric)).items : []
    }
    const read = completionSourceFor({ store: store as QueryStore, cluster: now.cluster, source: q?.source && !q.source.includes('$') ? q.source : undefined, ...DEFAULT_SUGGESTION_RANGE, now: Math.floor(Date.now() / SUGGESTION_CACHE_MS) * SUGGESTION_CACHE_MS, read: (key, fn) => queryClient.fetchQuery({ queryKey: key, queryFn: fn, staleTime: SUGGESTION_CACHE_MS }) })
    return (await read.attributeRead?.())?.names ?? []
  }, [queryClient])
  const shownCard = card && i.draft.form.queries.find((q) => q.refId === card.ref)?.expr === card.query ? card : null
  cardRef.current = shownCard?.ref

  const shownTold = told.map((n: LevelNotice) => (n.action && n.ref !== undefined && (!n.on || n.on !== queryAs(i.draft, n.ref)) ? { ...n, action: undefined } : n))

  return { available, changes, card: shownCard, labelNames, busy, say, explanation, readSummary, evidence, model, usage, estimate, answered, cluster: i.cluster, dashboardId: i.dashboardId, failure, held: live, original, asks, notPut: shownNotPut, told: shownTold, loadNames, putQuery, searchIn, answers, tries, dropped, syntaxRefused, notices, run, choose, answer, undo, forget }
}
