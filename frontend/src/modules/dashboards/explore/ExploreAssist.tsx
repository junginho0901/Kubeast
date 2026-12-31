import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { uiLang } from '@/utils/uiLang'
import type { AssistAnswer } from '../ai/assist'
import { ANSWER_FAILURES, CUT_ANSWER, UNREADABLE_ANSWER } from '../ai/useAssist'
import { NotPut, type Held } from '../ai/NotPut'
import { offerValues } from '../ai/valueOffer'
import { checkUnchecked, queryScope, readNamespaceList, readsNamespace, storeOfSignal, traceNamespaceAttribute, traceNamespaceLeft, type StoreSignal } from '../ai/queryScope'
import { AskChoices, type LoadNames } from '../ai/AskChoices'
import { Notices, type ShownNotice } from '../ai/Notices'
import { postAssist } from '../ai/postAssist'
import { applied, mayTry, NO_TRIES, triesOf, tryKey, type Tries } from '../ai/tryCount'
import type { ObsSources } from '@/utils/obsSources'
import { ActionButton } from '@/components/ui/ActionButton'
import { TextField } from '@/components/ui/TextField'
import { LABEL } from './controls'
import type { QueryStore } from './completion'
import { ATTRIBUTE_NAMES_MAX, attributeNamesFor, exploreAiBody, exploreAsk, isMasked, unfilledOf, questionGroup, type ExploreAiTask } from './exploreAi'
import { clusterWords, factsOf, storeFacts, type ClusterName, type FactList, type Facts } from '../ai/facts'
import { levelFit, type Levels } from '../ai/levelFit'
import { emptyValuesWhy } from '../ai/valueOffer'
import { listsWith, lookFor, lookNotices, namesWith, type Looked } from '../ai/lookFor'
import { findMetricNames } from './metricChips'
import { metricOf } from '../ai/metricOf'
import { metricLabelsFor } from '../ai/metricLabels'
import { answerFit } from './answerLanguage'
import { AnswerMarks, TokenLine } from '../ai/AnswerParts'
import { useAnswerId } from '../ai/useAnswerId'
import { estimateInputTokens } from '../ai/tokens'
import { AnswerCard, type CardRead } from '../ai/answer/AnswerCard'
import { keptWhy, moreFacts } from '../ai/answer/moreFacts'
import type { MetricMeta } from '../ai/answer/tree'
import { problemsOfRun } from './queryCheck'
import { widerRange, type AnswerRan, type NotRun, type Range, type Reread } from './useAnswerRun'
import { chipShown, QUESTION_NEEDS } from './metricChips'
import { METRIC_NAMES_MAX, type CachedNames, type CompletionSource } from './source'

interface Props {
  // the AI is on for this person (ai on, the tool grant)
  aiOn: boolean
  // the person may change dashboards on the cluster: the two query tasks write to the box and the server asks for it
  mayWrite: boolean
  cluster: string
  store: QueryStore
  kind: string
  draft: string
  onDraft: (text: string) => void
  // why the last run failed, or ''
  error: string
  range: { from: string; to: string }
  source: CompletionSource
  // the last run of the box's query ended with no error and nothing to draw
  empty?: boolean
  // sets the range on screen: the person's choice for the model's question, or the range an answer sets
  onRange?: (from: string, to?: string) => void
  // what the screen knows, sent with a press: the zone it draws times in, the namespace picked, every cluster's names and
  // what the last run drew
  timeZone?: string
  namespace?: string
  clusters?: readonly ClusterName[]
  drawn?: Facts['drawn']
  // what the cluster has connected
  obs: ObsSources
  // changes Explore's store; none on a screen held to one
  onStore?: (store: QueryStore) => void
  // the Builder mode of the card hides the AI line and keeps its state
  hidden?: boolean
  ref?: Ref<ExploreAssistHandle>
  // runs a query the AI put in, once, where that is safe to do unasked; with `block` nothing is run
  runAnswer?: (query: string, range?: Range, block?: NotRun) => AnswerRan
  // keeps the run on screen now, and gives back the way to it
  holdScreen?: () => (range: Range, left: Range) => void
  // what a range an answer sets asks of the screen as it is now
  judgeRange?: (range: Range) => Reread
  // the run on screen
  shown?: (CardRead & { expr: string; store: QueryStore; cluster: string; namespace: string }) | null
  // the person's own press of Run, with the range a held answer set
  onRun?: (range?: Range) => void
  // none where the run on screen cannot go to a dashboard
  onAdd?: () => void
}

// the query the card speaks of, and the one the change started from
// `again`: the words of the range on screen, kept for a new read; `readTo`, the end of the read it was offered on
// `on`: the range on screen when this one was kept; one the person picked since wins over it on a fix or a put
type Kept = Range & { again?: { readTo?: number }; on?: Range }

interface Card {
  query: string
  before?: string
  notRun?: NotRun
  // the range the answer set, held until the person runs the query
  range?: Kept
  // the words that asked for it; none for a correction asked for without any
  said: string
  meta: MetricMeta
}

export interface ExploreAssistHandle {
  // asks the AI to write a query for this text, as "Write the query" does
  write: (text: string) => void
}

// the answer was a query of another language: nothing went into the box
const OTHER_LANGUAGE = 'other_language'

// The AI under Explore's query box. "Write the query", "Refine this query" and "Fix with AI" make one request each, when
// pressed, put the query they get in the box and run it once where that is safe unasked (useAnswerRun.ts); nothing is
// saved. An example question of the empty result asks the same way (`write`). Where the AI is off or not granted,
// nothing of it is drawn.
export default function ExploreAssist({ aiOn, mayWrite, cluster, store, kind, draft, onDraft, error, range, source, obs, onStore, empty = false, onRange, timeZone = '', namespace = '', clusters, drawn, hidden = false, ref, runAnswer, holdScreen, judgeRange, shown, onRun, onAdd }: Props) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const inputId = useId()
  const input = useRef<HTMLInputElement>(null)
  const [hint, setHint] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [say, setSay] = useState('')
  const [failure, setFailure] = useState('')
  // what to check of the last press: the store's names were not read, or the answer may not be the store's language
  const [notices, setNotices] = useState<string[]>([])
  // the proposals each question has had put in the box
  const [tries, setTries] = useState<Tries>(NO_TRIES)
  const keyOf = (words: string) => tryKey(cluster, `${store}:${source.scope?.source ?? ''}`, words)
  // the box's text as this line last saw or wrote it: any other text is the person's
  const seen = useRef(draft)
  // the text the AI line last put in: a box that differs from it was changed by the person
  const wrote = useRef('')
  const put = (query: string) => { seen.current = query; wrote.current = query; onDraft(query) }
  const [asks, setAsks] = useState<AssistAnswer['ask']>([])
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const last = useRef<{ task: ExploreAiTask; text: string; fresh: boolean }>({ task: 'write_query', text: '', fresh: false })
  const [told, setTold] = useState<ShownNotice[]>([])
  // a longer range an answer set with no query to run it with: it waits for the person's press
  const [pending, setPending] = useState<Kept | null>(null)
  const [round, setRound] = useState(0)
  const [before, setBeforeState] = useState<string | null>(null)
  // read where the next answer is put in, before the state above has reached a render
  const beforeRef = useRef<string | null>(null)
  const setBefore = (text: string | null) => { beforeRef.current = text; setBeforeState(text) }
  const [answer, setAnswer] = useState<{ task: ExploreAiTask; model: string; usage: AssistAnswer['usage']; estimate: number | null } | null>(null)
  const answerId = useAnswerId(JSON.stringify([say, round, answer?.usage?.prompt_tokens ?? 0, answer?.usage?.completion_tokens ?? 0]))
  // a press is one at a time, and this says so at once
  const working = useRef(false)
  // why the last answer put no query in, and the words to ask again once the store has changed
  // `count`: the question a chosen query is counted for, when the answer itself put none in
  const [held, setHeld] = useState<(Held & { expr?: string; count?: string }) | null>(null)
  const again = useRef<{ store: QueryStore; cluster: string; text: string } | null>(null)
  // where the page is now: an answer asked of another store, cluster, store name or namespace is dropped
  const storeName = source.scope?.source ?? ''
  const at = useRef({ store, cluster, namespace, storeName, draft, range, onRange, readTo: shown?.toMs })
  at.current = { store, cluster, namespace, storeName, draft, range, onRange, readTo: shown?.toMs }
  const [card, setCard] = useState<Card | null>(null)
  // the run and range as they were before the first change of the AI's that Undo takes back, and the range it left
  const back = useRef<{ run?: (range: Range, left: Range) => void; range: Range; left: Range } | null>(null)
  // the words that made the query the AI last put in, and the queries each question was answered with
  const madeBy = useRef<{ query: string; words: string } | null>(null)
  const tried = useRef(new Map<string, string[]>())
  // the query the AI last put in: another one of its own on top of it leaves what Undo goes back to
  const ai = useRef<string | null>(null)
  // a range the person chose since the AI's last change is the one to go back to
  const keepChosen = () => {
    if (back.current && moved(back.current.left)) back.current.range = back.current.left = at.current.range
  }
  // Called just before the AI changes the box or the range: the one place what Undo goes back to is taken.
  const hold = () => {
    const box = at.current.draft
    const range = at.current.range
    if (!back.current || beforeRef.current === null || box !== ai.current) {
      setBefore(box)
      back.current = { run: holdScreen?.(), range, left: range }
    } else keepChosen()
    ai.current = box
    wrote.current = box
  }
  const leaves = (range: Range) => { if (back.current) back.current.left = range }
  const putAi = (query: string) => {
    hold()
    ai.current = query
    put(query)
  }
  // a range with no query: the run on screen is read again on it, as the person's own change of range reads it
  const applyRange = (range: Range) => {
    hold()
    leaves(range)
    at.current.onRange?.(range.from, range.to)
  }
  const left = () => at.current.store !== store || at.current.cluster !== cluster || at.current.namespace !== namespace || at.current.storeName !== storeName
  const startRun = (query: string, target?: Range, block?: NotRun): { notRun?: NotRun; stale?: boolean } => {
    if (!runAnswer) return { notRun: block }
    const ran = runAnswer(query, target, block)
    if (!ran.block && target) leaves(target)
    return { notRun: ran.block ?? undefined, stale: ran.stale }
  }
  const moved = (target?: Range) => (!!target && (target.from !== at.current.range.from || target.to !== at.current.range.to) ? target : undefined)
  // what waits for the press: a range not on screen yet, or, where the words are those on screen, a new read of it
  const waitFor = (target: Range | undefined, stale?: boolean): Kept | undefined => {
    const kept: Kept | undefined = stale && !moved(target) ? { from: at.current.range.from, to: at.current.range.to, again: { readTo: at.current.readTo } } : moved(target) ?? target
    return kept && { ...kept, on: at.current.range }
  }
  // a query the code writes (a fix of the card, or one the person puts in after all): in the box and, where safe, run
  const writeAndRun = (query: string, target?: Range) => {
    const from = at.current.draft
    const words = card?.said || (madeBy.current?.query === from ? madeBy.current.words : '')
    putAi(query)
    madeBy.current = words ? { query, words } : null
    setSay('')
    const range = moved(target)
    const { notRun, stale } = startRun(query, target, undefined)
    setCard((now) => ({ query, said: words, meta: now?.meta ?? {}, notRun, range: notRun ? waitFor(range ?? (stale ? target ?? at.current.range : undefined), stale) : undefined }))
  }
  // the card's Run: the person's press, which also applies the range held with the query
  const runCard = (range?: Range) => {
    if (range) {
      keepChosen()
      leaves(range)
    }
    setCard((now) => (now ? { ...now, range: undefined } : now))
    onRun?.(range)
  }

  // `fresh`: asked in a store the box's query is not of, which is left out
  // `looked`: the names a word of the model's found, which the person asks to write the query with
  const ask = async (task: ExploreAiTask, asked = text, fresh = false, given: Record<string, string> = {}, looked?: Looked) => {
    const key = keyOf(asked)
    if (working.current || !mayTry(tries, key)) return
    working.current = true
    last.current = { task, text: asked, fresh }
    setBusy(true)
    setFailure('')
    setHint('')
    setSay('')
    setNotices([])
    setTold([])
    setAsks([])
    setAnswers(given)
    setAnswer(null)
    setHeld(null)
    setPending(null)
    setCard(null)
    const pressDraft = draft
    const pressRange = range
    try {
      const expr = fresh ? '' : draft
      // the names, the namespace list and the log levels are read side by side; a fix is often pressed with an empty line:
      // the query and why it failed rank the names then
      const scoping = queryScope(queryClient, cluster, obs, store)
      const prometheus = store === 'prometheus'
      const [metric, attributes, scope, levels] = await Promise.all([
        prometheus && source.metricNames
          ? scoping.then((s) => findMetricNames(source.metricNames!, asked.trim() || draft, { namespaces: s.namespaces, picked: namespace, clusters: clusterWords(clusters), cached: source.cachedMetrics?.() ?? null, limit: METRIC_NAMES_MAX }))
          : null,
        prometheus ? null : attributeNamesFor(source, asked.trim() || `${draft} ${error}`, traceNamespaceAttribute(obs, store)),
        scoping,
        source.levels?.().catch((err): Levels => ({ lines: 0, with_level: 0, name: '', kind: '', values: [], metadata_names: [], filters: {}, text_filters: {}, unclassified: [], failed: (err as Error).message || 'failed' })),
      ])
      // a metrics store's label names are read after its metric names: of the metrics the query will read
      const read = attributes ?? (source.seriesLabels && !metric?.missing
        ? await metricLabelsFor(source.seriesLabels, metricOf([{ expr }]), metric?.names ?? [], asked.trim() || `${draft} ${error}`, metric?.cut)
        : null)
      const state = (missing?: boolean, failed?: string, held?: number) => (missing ? 'none' as const : failed && !held ? 'failed' as const : 'ok' as const)
      let lists: FactList[] = []
      if (metric) lists.push({ of: 'metrics', ref: 'A', state: state(metric.missing, metric.failed, metric.names.length), cut: metric.cut, looked_for: metric.words })
      // as the panel editor does, a metrics store's whole list of label names needs no word: they are in the body
      if (read && (!prometheus || read.failed || read.cut)) lists.push({ of: 'labels', ref: 'A', state: state(read.missing, read.failed, (read as { held?: number }).held ?? read.names.length), cut: read.cut })
      if (levels?.metadata_names.length) lists.push({ of: 'metadata', ref: 'A', state: 'ok', names: levels.metadata_names })
      let names = metric?.names ?? []
      let labels = read?.names ?? []
      if (looked) {
        names = namesWith(names, looked, 'metrics', METRIC_NAMES_MAX)
        labels = namesWith(labels, looked, 'labels', ATTRIBUTE_NAMES_MAX)
        lists = listsWith(lists, looked)
      }
      const failed = metric?.failed || read?.failed
      const notes = failed ? [t('dashboards.ai.namesUnread', { reason: failed })] : []
      const metricInfo = [...(source.cachedMetrics?.()?.info ?? []), ...(metric?.info ?? [])]
      let why = !fresh && empty ? keptWhy(queryClient, cluster, draft.trim(), { source: storeName, namespace, fromMs: shown?.fromMs, toMs: shown?.toMs }) : ''
      // without a press of "Why is it empty?", a fix reads which filter value the store does not have
      if (!why && task === 'fix_query' && !fresh && empty && store !== 'tempo' && store !== 'victorialogs') why = await emptyValuesWhy(source, draft)
      const facts = moreFacts(factsOf({
        timeZone, namespace, text: asked, cluster, clusters, stores: storeFacts(obs), lists, levels,
        result: !fresh && empty ? { ref: 'A', rows: 0 } : undefined, drawn: fresh || empty ? undefined : drawn,
      }), {
        names, info: metricInfo,
        // a refinement and a fix always say it, empty when the words are not known
        madeFrom: task === 'fix_query' || expr.trim() ? (madeBy.current?.query === draft ? madeBy.current.words : '') : undefined,
        tried: tried.current.get(key)?.filter((q) => q !== expr),
        why: why || undefined,
      })
      const body = { task, text: asked, store, kind, expr, error: fresh ? '' : error, empty: !fresh && empty, answers: given, range, names, labels, tries: triesOf(tries, key), lang: uiLang(), scope, facts }
      // the namespace names are checked by the server and are no input of the model
      const estimate = estimateInputTokens({ ...exploreAiBody(body), namespaces: undefined })
      if (left()) return
      const r = await exploreAsk((b) => postAssist(b, { cluster }), body)
      if (left()) return
      setRound((n) => n + 1)
      setAnswer({ task, model: r.model, usage: r.usage, estimate })
      if (r.unreadable) setFailure(r.cut ? CUT_ANSWER : UNREADABLE_ANSWER)
      else {
        // the language of every query the answer carries, held back or not
        const fits = await Promise.all([...(r.namespaces ?? []).map((q) => q.expr), ...(r.expr ? [r.expr] : r.fill ? [r.fill.expr] : [])].map((q) => answerFit(store, q)))
        if (left()) return
        if (fits.includes('other')) setFailure(OTHER_LANGUAGE)
        else {
          const shared = store === 'prometheus' && obs.metrics.shared
          // the level filter is held to what the lines of the query's selector carry
          let query = r.expr
          let levelNotices: ShownNotice[] = []
          if (query && source.levels && (store === 'loki' || store === 'victorialogs')) {
            const fit = await levelFit({ levels, query, store, read: source.levels })
            if (left()) return
            query = fit.query
            levelNotices = fit.notices.map((n) => ({
              id: n.id, args: n.args,
              ...(n.action ? { action: { id: n.action.id, run: () => { putAi(n.action!.query); setTold((now) => now.filter((x) => x.id !== n.id)) } } } : {}),
            }))
          }
          // a namespace the answer's query names that the cluster does not list
          let unlisted = false
          const checked = query ?? r.fill?.expr
          if (checked && r.unchecked) {
            const { missing, unknown } = await checkUnchecked(queryClient, cluster, r.unchecked)
            if (left()) return
            unlisted = missing.length > 0
            if (unknown.length > 0) notes.push(scope.namespaces ? t('dashboards.ai.namespaceUnchecked', { name: unknown.join(', ') }) : t('dashboards.ai.namespaceUnread'))
            if (missing.length > 0) notes.push(t('dashboards.ai.namespaceNotListed', { name: missing.join(', ') }))
            if (missing.length > 0 && shared) notes.push(t('dashboards.ai.namespaceShared'))
          } else if (checked && (!scope.namespaces || r.without?.includes('namespaces')) && readsNamespace(checked, obs.logs.names.namespace)) notes.push(t('dashboards.ai.namespaceUnread'))
          // a trace query without the namespace the words name is said
          if (checked && store === 'tempo') {
            const unfiltered = traceNamespaceLeft([asked, ...Object.values(given)].join(' '), scope.namespaces, checked, traceNamespaceAttribute(obs, store),
              queryClient.getQueryData<{ cluster_namespaces?: Record<string, string[]> }>(['me'])?.cluster_namespaces?.[cluster])
            if (unfiltered.length > 0) notes.push(t('dashboards.ai.traceNamespaceLeft', { name: unfiltered.join(', ') }))
          }
          const broken = query ? (await problemsOfRun(store, query)).length > 0 : false
          if (left()) return
          // the range the answer sets, unless the person chose another while it was awaited
          const target = r.range && at.current.range.from === pressRange.from && at.current.range.to === pressRange.to ? r.range : undefined
          // asked before anything runs: the run on screen is what the range is held against
          const ranged = !target ? 'same' : judgeRange?.(target) ?? (widerRange(target, at.current.range, Date.now(), timeZone) ? 'ask' : moved(target) ? 'read' : 'same')
          const rangeNote = () => { if (target) notes.push(t(`dashboards.explore.ai.${ranged === 'same' ? 'rangeSame' : 'rangeSet'}`, { from: target.from, to: target.to, interpolation: { escapeValue: false } })) }
          if (query) {
            const meta = Object.fromEntries(metricInfo.map((m) => [m.name, { type: m.type, unit: m.unit }]))
            const base = !fresh && expr.trim() ? expr : undefined
            tried.current.set(key, [...(tried.current.get(key) ?? []).filter((q) => q !== query), query].slice(-3))
            // a fix asked without words keeps those that made the query it corrects
            const words = task === 'fix_query' && !asked.trim() ? (madeBy.current?.query === pressDraft ? madeBy.current.words : '') : asked
            const range = moved(target)
            // what the person typed while the answer was awaited is theirs: the query waits for their press
            if (at.current.draft !== pressDraft) setCard({ query, before: base, notRun: 'edited', said: words, meta, range: waitFor(range) })
            else {
              putAi(query)
              madeBy.current = words ? { query, words } : null
              setTries((n) => applied(n, key))
              // only the words that were sent: what was typed since is for the next press
              setText((now) => (now === asked ? '' : now))
              const block = unlisted ? 'held' : broken ? 'syntax' : fits.includes('unsure') ? 'language' : undefined
              const { notRun, stale } = startRun(query, target, block)
              if (runAnswer && (!notRun || (notRun === 'same' && ranged === 'same'))) rangeNote()
              setCard({ query, before: base, notRun, said: words, meta, range: notRun ? waitFor(range ?? (stale ? target ?? at.current.range : undefined), stale) : undefined })
              if (fits.includes('unsure')) notes.push(t('dashboards.ai.languageUnsure'))
            }
          }
          // An answer with no query to run. The range of one whose query is still to be chosen or filled in is that
          // query's, and waits with it. Another waits where the read it brings would not be cheap or safe.
          if (target && !(query && runAnswer)) {
            if (ranged === 'same') rangeNote()
            else if (ranged === 'ask' || r.namespaces || r.fill) setPending(waitFor(target, !moved(target)) ?? null)
            else if (at.current.onRange) {
              if (moved(target)) applyRange(target)
              else at.current.onRange(target.from, target.to)
              rangeNote()
            }
          }
          if (r.unfilled.length > 0 && !r.fill) notes.push(t('dashboards.ai.unfilled', { names: r.unfilled.join(', '), interpolation: { escapeValue: false } }))
          if (r.dropped > 0) notes.push(t('dashboards.ai.dropped', { count: r.dropped }))
          const kept = r.expr ? r.kept : undefined
          const fill = r.fill && [{ ref_id: 'A', ...r.fill }]
          const elsewhere = r.expr && query === r.expr ? r.elsewhere : undefined
          if (r.namespaces || kept || r.store || fill || elsewhere) setHeld({ namespaces: r.namespaces, fill, kept, elsewhere, store: r.store, put: !!query, shared, expr: query || undefined, count: query ? undefined : key })
          // the sentence of an answer that was held back or not put in speaks of a query that is not there
          if (!r.namespaces && (query || (!r.queried && (r.range || (!r.store && !r.proposed))))) setSay(r.say)
          setAsks(r.asks)
          // a fix of a query that found nothing: a filter's value the store does not have is named, with those it has. Read
          // after the answer is shown: a slow store does not hold it back
          if (task === 'fix_query' && empty && (store === 'prometheus' || store === 'loki')) {
            const values = await offerValues(source, 'A', query || pressDraft).catch(() => [])
            if (left()) return
            if (values.length > 0) setHeld((now) => ({ ...(now ?? { put: !!query, shared }), values }))
          }
          // the model asks for more names of a cut list: they are read now, and asking again is the person's press
          const found = await lookFor(r.lookFor, lists, async (w) => (
            w.list === 'metrics' && source.metricNames ? source.metricNames(w.word) : w.list === 'labels' ? (source.attributeRead?.() ?? source.seriesLabels?.('') ?? { names: [] }) : { names: [] }
          ), { metrics: names, labels })
          if (left()) return
          const offered = lookNotices(found).map((n): ShownNotice => (
            n.id.startsWith('names_found') ? { ...n, action: { id: 'useNames', run: () => void askNow.current(task, asked, fresh, given, found) } } : n
          ))
          const cutUnsaid = !query && metric?.cut && ![...r.notices, ...offered].some((n) => n.id === 'list_cut')
          setTold([
            ...r.notices, ...levelNotices, ...offered,
            // an answer that proposed nothing and asks nothing, whatever its sentence says it did or will do
            ...(!r.proposed && !r.range && !r.store && !r.namespaces && r.asks.length === 0 && offered.length === 0 ? [{ id: 'nothing_done' }] : []),
            ...(cutUnsaid ? [{ id: 'list_cut' }] : []),
            ...(metric?.missing || read?.missing ? [{ id: 'no_store' }] : []),
            ...(metric?.namespaces ? [{ id: 'own_namespaces', args: { names: metric.namespaces } }] : []),
          ])
        }
      }
      setNotices(notes)
    } catch (err) {
      if (left()) return
      const e = err as { response?: { data?: { detail?: unknown } }; message?: string }
      const detail = e.response?.data?.detail
      setFailure(typeof detail === 'string' && detail ? detail : e.message || 'failed')
    } finally {
      if (left()) setNotices([t(at.current.cluster !== cluster ? 'dashboards.ai.clusterMoved' : 'dashboards.explore.ai.moved')])
      working.current = false
      setBusy(false)
    }
  }

  // a button of an earlier answer asks of the box, the range and the counts of now
  const askNow = useRef(ask)
  askNow.current = ask

  // the person's own text in the box starts every count again
  useEffect(() => {
    if (draft === seen.current) return
    seen.current = draft
    setTries(NO_TRIES)
  }, [draft])

  const choose = (field: string, value: string) => {
    setAnswers((now) => ({ ...now, [field]: value }))
    if (field === 'range') onRange?.(value)
  }
  const loadNames: LoadNames = async (field, typed) => {
    if (field === 'metric') {
      const found = await source.suggest({ kind: 'metric', prefix: typed, from: 0, to: 0 })
      return { items: found.items.filter((s) => s.kind === 'metric').map((s) => s.label), truncated: found.truncated, failed: found.failed }
    }
    const all = await readNamespaceList(queryClient, cluster)
    const found = all.filter((n) => n.includes(typed))
    return { items: found.slice(0, 200), truncated: found.length > 200 }
  }

  // what was held back was of the store and cluster it was asked in
  useEffect(() => {
    setCard(null)
    back.current = null
    setBefore(null)
    setPending(null)
    madeBy.current = null
  }, [store, cluster, namespace, storeName])

  useEffect(() => {
    setHeld(null)
    setAsks([])
    setTold([])
    const next = again.current
    again.current = null
    if (next && next.store === store && next.cluster === cluster) void ask('write_query', next.text, true)
    // only the change of store or cluster asks again, with the render's own values
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, cluster])

  const searchIn = (signal: StoreSignal) => {
    const next = storeOfSignal(obs, signal)
    if (!next || next === store || !onStore) return
    again.current = { store: next, cluster, text: text.trim() ? text : last.current.text }
    onStore(next)
  }

  const write = (asked: string) => {
    setText(asked)
    // the line may be hidden by the Builder mode until the page has put Code back
    setTimeout(() => input.current?.focus(), 0)
    if (!mayTry(tries, keyOf(asked))) return setHint(t('dashboards.explore.ai.tryLimit'))
    void ask('write_query', asked, !!draft.trim())
  }
  useImperativeHandle(ref, () => ({ write }))
  if (!aiOn || !mayWrite) return null

  // the query the card speaks of is still the box's, or waits to go in: Enter goes on from it
  const carded = card && (card.notRun === 'edited' || draft === card.query) ? card : null
  const followUp = !!carded && carded.notRun !== 'edited'
  // a range kept for a new read is the screen's as it was when offered, not one the answer set: the card's own presses
  // leave the range on screen as it is
  const cardRange = carded?.range && !carded.range.again ? { from: carded.range.from, to: carded.range.to } : undefined
  // a fix or a put of the card takes the answer's range only while the screen's is the one it was kept beside
  const on = carded?.range?.on
  const fixRange = on && on.from === range.from && on.to === range.to ? cardRange : undefined
  const refinable = !!draft.trim()
  const submit = (refine: boolean) => {
    if (!text.trim()) {
      setHint(t('dashboards.explore.ai.askEmpty'))
      input.current?.focus()
      return
    }
    if (!mayTry(tries, keyOf(text))) return setHint(t('dashboards.explore.ai.tryLimit'))
    void ask('write_query', text, !refine && refinable)
  }
  const limited = !mayTry(tries, keyOf(text))
  const fixShown = (!!error || empty) && !!draft.trim()
  const read = carded && shown && shown.expr === carded.query.trim() && shown.store === store && shown.cluster === cluster && shown.namespace === namespace ? shown : null
  // the range held for the person: of the card once its query has a read on screen (the card's own Run is gone then), else of an answer with no query
  const waiting = carded ? (read ? carded.range : undefined) : pending
  // a new read is offered only while the screen is the one it was offered on
  const heldRange = waiting?.again && (moved(waiting) || waiting.again.readTo !== shown?.toMs) ? undefined : waiting
  const status = carded || pending || hint || failure || say || held || asks.length > 0 || notices.length > 0 || answer || fixShown || before !== null
  return (
    <section className="col-span-2 mt-1 grid grid-cols-subgrid gap-x-2 gap-y-1" aria-label={t('dashboards.explore.ai.title')} hidden={hidden} data-testid="explore-ai">
      <form className="col-span-2 grid grid-cols-subgrid items-start gap-y-1" onSubmit={(e) => { e.preventDefault(); submit(followUp) }}>
        <label htmlFor={inputId} className={LABEL} data-testid="explore-ai-label">{t('dashboards.explore.ai.askLabel')}</label>
        <span aria-hidden />
        <TextField ref={input} id={inputId} size="small" value={text} maxLength={1000} onChange={(e) => { setText(e.target.value); setHint('') }} placeholder={followUp ? t('dashboards.explore.ai.followUp') : t(`dashboards.explore.ai.askPlaceholder.${questionGroup(store)}`)} className="font-normal" data-testid="explore-ai-text" />
        {/* the one of the two that Enter means is the form's submit button */}
        <div className="flex flex-col gap-1">
          <ActionButton type={followUp ? 'button' : 'submit'} size="small" className="w-full" disabled={busy} progressWords loading={busy} onClick={followUp ? () => submit(false) : undefined} data-testid="explore-ai-write">
            {busy ? t('dashboards.ai.working') : t(refinable ? 'dashboards.explore.ai.writeNew' : 'dashboards.ai.writeQuery')}
          </ActionButton>
          {refinable && (
            <ActionButton type={followUp ? 'submit' : 'button'} size="small" className="w-full" disabled={busy} onClick={followUp ? undefined : () => submit(true)} data-testid="explore-ai-refine">
              {t('dashboards.explore.ai.refine')}
            </ActionButton>
          )}
        </div>
      </form>
      {status && (
        <div className="col-span-2 mt-1 flex flex-col gap-2" data-testid="explore-ai-status">
          {(fixShown || before !== null) && (
            <div className="flex flex-wrap items-center gap-2">
              {fixShown && (
                <ActionButton size="xsmall" disabled={busy || limited} title={limited ? t('dashboards.explore.ai.tryLimit') : undefined} onClick={() => void ask('fix_query')} data-testid="explore-ai-fix">
                  {t('dashboards.ai.fix')}
                </ActionButton>
              )}
              {before !== null && (
                <ActionButton
                  size="xsmall"
                  onClick={() => {
                    const changed = draft !== wrote.current
                    put(before)
                    setBefore(changed ? draft : null)
                    back.current?.run?.(back.current.range, back.current.left)
                    back.current = null
                    setPending(null)
                    setCard(null)
                    // what was said of the answer's query goes with it
                    setSay('')
                    setNotices([])
                    setTold([])
                    if (held?.kept) setHeld(null)
                  }}
                  data-testid="explore-ai-undo"
                >
                  {t('dashboards.ai.undo')}
                </ActionButton>
              )}
            </div>
          )}
          {heldRange && (
            <div className="flex flex-wrap items-center gap-2">
              {/* after a read that failed the screen holds no earlier result to speak of */}
              {!(heldRange.again && shown?.error) && <p role="status" className="text-xs text-fg-neutral-muted" data-testid="explore-ai-held-range">{heldRange.again ? t('dashboards.aiCard.readEarlier') : t('dashboards.aiCard.heldRange', { from: heldRange.from, to: heldRange.to, interpolation: { escapeValue: false } })}</p>}
              <ActionButton size="xsmall" onClick={() => { if (heldRange.again) at.current.onRange?.(heldRange.from, heldRange.to); else applyRange(heldRange); setPending(null); setCard((now) => (now ? { ...now, range: undefined } : now)) }} data-testid="explore-ai-apply-range">{t(heldRange.again ? 'dashboards.explore.ai.readAgain' : 'dashboards.explore.ai.applyRange')}</ActionButton>
            </div>
          )}
          {hint && <p role="status" className="text-xs text-fg-neutral-muted" data-testid="explore-ai-hint">{hint}</p>}
          {failure && <p role="alert" className="text-xs text-fg-critical" data-testid="explore-ai-failure">{failure in ANSWER_FAILURES ? t(ANSWER_FAILURES[failure]) : failure === OTHER_LANGUAGE ? t('dashboards.ai.otherLanguage') : t('dashboards.ai.failed', { reason: failure })}</p>}
          {notices.map((n) => <p key={n} role="status" className="text-xs text-fg-neutral-muted" data-testid="explore-ai-notice">{n}</p>)}
          {carded && (
            <>
              <p className="text-xs text-fg-neutral-muted wrap-anywhere" data-testid="explore-ai-said">{carded.said ? t('dashboards.explore.ai.youAsked', { words: carded.said, interpolation: { escapeValue: false } }) : t('dashboards.aiCard.fixed')}</p>
              <AnswerCard
                store={store}
                query={carded.query}
                before={carded.before}
                read={read}
                notRun={!read && carded.notRun ? [t(`dashboards.aiCard.why.${carded.notRun}`), carded.range && !carded.range.again && t('dashboards.aiCard.heldRange', { from: carded.range.from, to: carded.range.to, interpolation: { escapeValue: false } }), carded.range && !carded.range.again && carded.notRun !== 'edited' && onRun && t('dashboards.aiCard.heldRangeRun')].filter(Boolean).join(' ') : undefined}
                meta={carded.meta}
                onFix={(q) => writeAndRun(q, fixRange)}
                labels={async (parts) => (store === 'prometheus'
                  ? (await source.suggest({ kind: 'labelName', metric: parts?.what[0], prefix: '', from: 0, to: 0 })).items.map((x) => x.label)
                  : (await source.attributeRead?.())?.names ?? [])}
                // the card goes while the answer is awaited: the line it was asked from keeps the keyboard
                onAiFix={limited || busy ? undefined : () => { input.current?.focus(); void ask('fix_query') }}
                actions={(
                  <>
                    {carded.notRun === 'edited' && <ActionButton size="xsmall" onClick={() => writeAndRun(carded.query, fixRange)} data-testid="explore-ai-put">{t('dashboards.ai.putAsIs')}</ActionButton>}
                    {!read && carded.notRun && carded.notRun !== 'edited' && onRun && <ActionButton size="xsmall" onClick={() => runCard(cardRange)} data-testid="explore-ai-run">{t('dashboards.explore.run')}</ActionButton>}
                    {read && onAdd && <ActionButton size="xsmall" onClick={onAdd} data-testid="explore-ai-add">{t('dashboards.explore.addToDashboard')}</ActionButton>}
                  </>
                )}
              />
            </>
          )}
          {say && <p className="text-sm text-fg-neutral wrap-anywhere" data-testid="explore-ai-say">{say}</p>}
          <AskChoices asks={asks} answers={answers} onChoose={choose} load={loadNames} busy={busy} onSubmit={() => { input.current?.focus(); void ask(last.current.task, last.current.text, last.current.fresh, answers) }} />
          {held && (
            <NotPut
              // the kept line and its swap speak of the query as put in: none once the box was edited
              held={{
                ...held,
                kept: draft === held.expr ? held.kept : undefined,
                // the other label is offered only while the query returns nothing
                elsewhere: empty && draft === held.expr ? held.elsewhere : undefined,
                values: held.values?.filter((v) => v.was === draft),
              }}
              disabled={busy}
              // a swap of a kept name is one more change of the answer: Undo still goes back to what was typed
              onQuery={(_, q) => {
                // a chosen namespace query is looked at as an answer's is: the fill button's own press is the person's say
                const names = held.namespaces ? unfilledOf({ actions: [{ id: 'set_query', args: { ref_id: 'A', expr: q } }] } as unknown as AssistAnswer, `${draft}\n${last.current.text}`) : []
                if (names.length > 0) {
                  if (names.some(isMasked)) return setNotices([t('dashboards.ai.unfilled', { names: names.join(', '), interpolation: { escapeValue: false } })])
                  return setHeld({ ...held, namespaces: undefined, fill: [{ ref_id: 'A', names, expr: q }] })
                }
                putAi(q)
                madeBy.current = last.current.text ? { query: q, words: last.current.text } : null
                setCard({ query: q, said: last.current.text, meta: {}, notRun: 'picked', range: pending ?? undefined })
                setPending(null)
                const { count } = held
                if (count) setTries((n) => applied(n, count))
                // what was said of another store stays
                setHeld(held.store ? { store: held.store, put: true } : null)
              }}
              onStore={onStore && text.trim() && !limited ? searchIn : undefined}
            />
          )}
          {answer && <TokenLine estimate={answer.estimate} usage={answer.usage} model={answer.model} />}
          {answer && say && !busy && (
            <AnswerMarks key={answerId} surface="explore" task={answer.task} cluster={cluster} dashboardId="" answerId={answerId} model={answer.model} />
          )}
        </div>
      )}
      {/* outside the block above: the region is there before the first answer, so what appears in it is read out */}
      <div className="col-span-2"><Notices items={told} /></div>
    </section>
  )
}

// The example questions of the empty result: a press asks the AI to write that query, as "Write the query" does, in the
// same screen.
// `names` are what the cache already holds of the metric names (null: none read yet); a question is left out only when they are the whole list and lack what it needs.
export function ExploreQuestions({ store, onPick, names }: { store: QueryStore; onPick: (text: string) => void; names: CachedNames | null }) {
  const { t } = useTranslation()
  const captionId = useId()
  const group = questionGroup(store)
  const shown = (['a', 'b'] as const).filter((k) => chipShown(QUESTION_NEEDS[group][k], names))
  if (shown.length === 0) return null
  return (
    <div className="flex flex-col items-start gap-2">
      <p id={captionId} className="text-xs text-fg-neutral-muted">{t('dashboards.explore.ai.examples')}</p>
      <ul className="flex flex-wrap gap-2" aria-labelledby={captionId}>
        {shown.map((k) => (
          <li key={k}>
            <ActionButton size="xsmall" onClick={() => onPick(t(`dashboards.explore.ai.q.${group}.${k}`))} data-testid={`explore-ai-q-${k}`}>
              {t(`dashboards.explore.ai.q.${group}.${k}`)}
            </ActionButton>
          </li>
        ))}
      </ul>
    </div>
  )
}
