import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'

import { useAIState } from '@/hooks/usePrometheusQuery'
import { api } from '@/services/api'
import { client } from '@/services/api/client'
import { hasPermission, parsePermissions } from '@/utils/permissions'
import { uiLang } from '@/utils/uiLang'
import { changesOn } from '../access'
import type { BuilderSource } from '../edit/builder/source'
import { moveToStore } from '../edit/draft'
import { CHECK_LANG, checkLoaded, type QueryProblem } from '../explore/queryCheck'
import { pickMetricNames, searchWord } from '../explore/metricChips'
import { jobsOf, type Target } from '../diagnose'
import { metricOf } from './metricOf'
import { attributeNamesFor } from '../explore/exploreAi'
import { answerFit } from '../explore/answerLanguage'
import type { QueryStore } from '../explore/completion'
import { DEFAULT_SUGGESTION_RANGE, SUGGESTION_CACHE_MS, completionSourceFor } from '../explore/useCompletionSource'
import { isExpressionTarget } from '../expressions'
import type { Panel, Query } from '../model'
import type { ObsSources } from '@/utils/obsSources'
import type { Held } from './NotPut'
import { queryScope, storeOfSignal, type QueryScope, type StoreSignal } from './queryScope'
import { targetExprs, targetsNote, type TargetsNote } from './targetsNote'
import { estimateInputTokens } from './tokens'
import {
  applyActions, changedKeys, mayProposeQueries, requestBody, withKeys,
  type AssistAnswer, type Change, type ReadSummary, type EditorDraft, type RequestInput, type Task, type TransformInfo,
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

export const TOOL_PERMISSION = 'ai.tool.dashboards_assist'
export const READ_PERMISSION ='resource.dashboard.read'

export interface AssistInput {
  cluster: string
  // the dashboard's own cluster setting ("*": the one the viewer picks), for the write grant
  scopeCluster: string
  dashboardId: string
  draft: EditorDraft
  // sets the draft; reads says a query or the time range changed, so the preview reads once
  setDraft: (draft: EditorDraft, reads: boolean) => void
  suggested: string[]
  // what the preview showed: its error words, or that it drew nothing
  error: string
  empty: boolean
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
}

export interface AssistNotice { key: 'namesUnread' | 'namespaceUnread' | 'namespaceUnchecked' | 'languageUnsure' | 'otherLanguage' | 'clusterMoved' | 'storeMoved'; params: Record<string, string> }

export interface AssistState {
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
  run: (task: Task, text?: string, answers?: Record<string, string>, extra?: { step?: number }) => Promise<void>
  choose: (field: string, value: string) => void
  // asks again with the choices made (the model's question answered)
  answer: () => Promise<void>
  undo: () => void
  forget: () => void
}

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

// The held fields the person has not changed since the AI set them (`set`: the draft as the AI left it)
const stillAI = (list: Change[], set: EditorDraft | null, draft: EditorDraft): Change[] => {
  if (!set) return []
  const moved = changedKeys(set, draft)
  return list.filter((c) => !moved.has(c.key))
}

export function useAssist(i: AssistInput): AssistState {
  const ai = useAIState()
  const queryClient = useQueryClient()
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, staleTime: 30_000 })
  const matrix = parsePermissions(me.data?.permissions_matrix)
  const key = i.cluster || '*'
  const available = ai === 'on' && !!i.cluster && hasPermission(matrix, TOOL_PERMISSION, key) && hasPermission(matrix, READ_PERMISSION, key)
  const changes = available && changesOn(me.data, i.scopeCluster)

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
  const [notPut, setNotPut] = useState<Held | null>(null)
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
  const last = useRef<{ task: Task; text: string }>({ task: 'adjust', text: '' })

  const live = stillAI(held, after.current, i.draft)

  // an answer's actions on the draft as it is now; `sent` is the draft they were asked of
  const apply = useCallback((data: Pick<AssistAnswer, 'actions' | 'dropped'>, sent: EditorDraft, otherLanguage: ReadonlySet<string>) => {
    if (data.actions.length === 0) return undefined
    // the draft as it is now: the person went on while the answer was awaited
    const now = latest.current
    const meanwhile = changedKeys(sent, now.draft)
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
    return done.draft
  }, [])

  const run = useCallback(async (task: Task, text = '', given: Record<string, string> = {}, extra?: { step?: number }) => {
    if (working.current) return
    if ((task === 'fix_query' || task === 'write_query') && !mayProposeQueries(triesNow.current)) return
    working.current = true
    const cur = latest.current
    last.current = { task, text }
    setBusy(true)
    setFailure('')
    setSay('')
    setNotices([])
    setAsks([])
    setNotPut(null)
    setExplanation('')
    setReadSummary(undefined)
    setEvidence(undefined)
    setUsage(undefined)
    setEstimate(null)
    setAnswered(null)
    try {
      // the names the builder already holds (one kept read each, the editor's budget), never a value: the metrics, and the
      // label names of the metric the panel's query reads
      const explain = task === 'explain_panel'
      // the two transformation tasks work on tables the panel has already read: no store is asked, no metric names listed
      const onTables = task === 'write_transform' || task === 'explain_transform'
      // metric names are a metric store's; a log or trace store is told its own label or attribute names, those of the
      // first query's store (the one the model writes when the person names none)
      const asked = cur.draft.form.queries.filter((q) => !isExpressionTarget(q))
      const storeOf = (q?: Query) => q?.store || 'prometheus'
      const hasMetrics = asked.length === 0 || asked.some((q) => storeOf(q) === 'prometheus')
      const lead = explain || onTables ? 'prometheus' : storeOf(asked[0])
      const metric = explain || onTables ? '' : metricOf(cur.draft.form.queries)
      // the list is cut at 200 names in alphabetical order, so a metric of the question can lie past it: only when the
      // plain list came back cut, the one word of the question (or of the query's metric) is read too (at most two reads
      // for a press), its names put first
      let names: string[] = []
      // a query that reads a metrics store registered by name gets that store's names
      const named = asked[0]?.source
      const metricSource = lead === 'prometheus' && named && !named.includes('$') && cur.sourceFor ? cur.sourceFor(named).source : cur.source
      if (!explain && !onTables && hasMetrics) {
        const all = await metricSource.metrics('')
        const word = all.truncated ? searchWord(text) || searchWord(metric.replace(/[_:]/g, ' ')) : ''
        const found = word ? (await metricSource.metrics(word)).items : []
        names = pickMetricNames(text || metric.replace(/[_:]/g, ' '), [...new Set([...found, ...all.items].map((m) => m.name))], 200)
      }
      const info = onTables ? cur.transformInfo?.(extra?.step) : undefined
      let labels: string[] = []
      const notes: AssistNotice[] = []
      if (lead === 'loki' || lead === 'victorialogs' || lead === 'tempo') {
        // a store named by a variable is read as the preview reads it
        const named = (cur.resolveQueries ? cur.resolveQueries([asked[0]])[0] : asked[0]).source
        const store = completionSourceFor({
          store: lead, cluster: cur.cluster, source: named && !named.includes('$') ? named : undefined, ...DEFAULT_SUGGESTION_RANGE,
          // presses within a minute ask the same names, so they are read once
          now: Math.floor(Date.now() / SUGGESTION_CACHE_MS) * SUGGESTION_CACHE_MS,
          read: (key, read) => queryClient.fetchQuery({ queryKey: key, queryFn: read, staleTime: SUGGESTION_CACHE_MS }),
        })
        // a fix is often pressed with no words: the query and why it failed rank the names then
        const read = await attributeNamesFor(store, text.trim() || `${asked[0].expr ?? ''} ${cur.error}`)
        labels = read.names
        if (read.failed) notes.push({ key: 'namesUnread', params: { reason: read.failed } })
      } else if (metric && lead === 'prometheus') labels = (await metricSource.labelNames(metric)).items.slice(0, 100)
      const queries = explain && cur.resolveQueries ? cur.resolveQueries(cur.draft.form.queries) : cur.draft.form.queries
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
          thresholds: cur.draft.form.thresholds ? cur.draft.form.steps : [], suggested: cur.suggested, error: cur.error, empty: cur.empty, shape: cur.shape, options: cur.draft.form.options, targets,
          ...(onTables ? {
            transforms: cur.draft.form.transforms.map((t) => ({ id: t.id, options: optionsOf(t) ?? {}, disabled: t.disabled, applyTo: appliesTo(t) })),
            transformInput: info?.input ?? [],
            transformStep: info?.step,
          } : {}),
        },
      }
      let scope: QueryScope | undefined
      if ((task === 'fix_query' || task === 'write_query' || task === 'adjust') && cur.obs) scope = await queryScope(queryClient, cur.cluster, cur.obs, lead as QueryStore)
      const body = { ...requestBody(input), ...scope }
      // the namespace names are checked by the server and are no input of the model
      setEstimate(estimateInputTokens({ ...body, namespaces: undefined }))
      const { data } = await client.post<AssistAnswer>('/ai/screen-assist', body, { headers: { 'X-Cluster-Name': cur.cluster }, timeout: 90_000 })
      // an answer asked of another cluster is dropped: it speaks of what is no longer shown
      if (latest.current.cluster !== cur.cluster) {
        triesNow.current = data.tries
        setTries(data.tries)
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
      triesNow.current = data.tries
      setTries(data.tries)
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
      setNotices(notes)
      if (explain || task === 'explain_transform') {
        setExplanation(data.say)
        setReadSummary(data.summary)
        return
      }
      if (data.invalid) {
        setFailure(UNREADABLE_ANSWER)
        return
      }
      setSay(data.say)
      setAsks(data.ask)
      const put = actions.some((x) => x.id === 'set_query')
      // the sentence of an answer that was held back speaks of a query that is not there
      if (data.namespace_held || (data.store && !put)) setSay('')
      if (data.namespace_unchecked) notes.push({ key: 'namespaceUnchecked', params: { name: data.namespace_unchecked.join(', ') } })
      else if (scope && !scope.namespaces && actions.some((x) => x.id === 'set_query' && /namespace/i.test(String(x.args.expr)))) notes.push({ key: 'namespaceUnread', params: {} })
      setNotices([...notes])
      const filled = apply({ actions, dropped }, cur.draft, otherLanguage)
      // a name is said to be kept only of a query the draft now holds
      const inBox = keptQueries.filter((k) => actions.some((x) => x.id === 'set_query' && x.args.ref_id === k.ref_id
        && filled?.form.queries.find((q) => q.refId === k.ref_id)?.expr?.trim() === String(x.args.expr).trim()))
      if (otherStore || heldQueries.length > 0 || inBox.length > 0) {
        setNotPut({ namespaces: heldQueries, kept: inBox, store: otherStore, put, labelled: cur.draft.form.queries.length > 1 })
      }
    } catch (err) {
      setFailure(detailOf(err))
    } finally {
      working.current = false
      setBusy(false)
    }
  }, [queryClient, apply])

  const choose = useCallback((field: string, value: string) => setAnswers((a) => ({ ...a, [field]: value })), [])
  const answer = useCallback(() => run(last.current.task, last.current.text, answers), [run, answers])
  // the query the person picked after all, put in as the answer's would have been (its syntax checked, one undo)
  const putQuery = useCallback(async (ref: string, expr: string) => {
    const rest = notPut?.namespaces?.filter((q) => q.ref_id !== ref) ?? []
    const kept = notPut?.kept?.filter((q) => q.ref_id !== ref) ?? []
    setNotPut(rest.length > 0 || kept.length > 0 || notPut?.store ? { ...notPut, namespaces: rest, kept } : null)
    apply({ actions: [{ id: 'set_query', args: { ref_id: ref, expr } }], dropped: [] }, latest.current.draft, new Set())
  }, [notPut, apply])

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
    void run('write_query', next.text)
  }, [reads0, run])

  const askedOf = `${i.cluster} ${storesOf(i.draft)}`
  useEffect(() => { setNotPut(null) }, [askedOf])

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
    setSay('')
    setNotPut(null)
    if (mine.length > 0) now.setDraft(withKeys(now.draft, was, mine), reads(mine))
  }, [])

  const original = live.length > 0 && before.current ? withKeys(i.draft, before.current, live.map((c) => c.key)) : null

  return { available, changes, busy, say, explanation, readSummary, evidence, model, usage, estimate, answered, cluster: i.cluster, dashboardId: i.dashboardId, failure, held: live, original, asks, notPut, putQuery, searchIn, answers, tries, dropped, syntaxRefused, notices, run, choose, answer, undo, forget }
}
