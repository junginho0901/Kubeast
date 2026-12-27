import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { uiLang } from '@/utils/uiLang'
import type { AssistAnswer } from '../ai/assist'
import { UNREADABLE_ANSWER } from '../ai/useAssist'
import { NotPut, type Held } from '../ai/NotPut'
import { checkUnchecked, queryScope, readNamespaceList, readsNamespace, storeOfSignal, type StoreSignal } from '../ai/queryScope'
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
import { listsWith, lookFor, lookNotices, namesWith, type Looked } from '../ai/lookFor'
import { findMetricNames } from './metricChips'
import { answerFit } from './answerLanguage'
import { AnswerMarks, TokenLine } from '../ai/AnswerParts'
import { useAnswerId } from '../ai/useAnswerId'
import { estimateInputTokens } from '../ai/tokens'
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
}

export interface ExploreAssistHandle {
  // asks the AI to write a query for this text, as "Write the query" does
  write: (text: string) => void
}

// the answer was a query of another language: nothing went into the box
const OTHER_LANGUAGE = 'other_language'

// The AI under Explore's query box. "Write the query" and "Fix with AI" make one request each, when pressed, and put the
// query they get in the box: it is not run and nothing is saved; an example question of the empty result asks the same
// way (`write`). Where the AI is off or not granted, nothing of it is drawn.
export default function ExploreAssist({ aiOn, mayWrite, cluster, store, kind, draft, onDraft, error, range, source, obs, onStore, empty = false, onRange, timeZone = '', namespace = '', clusters, drawn, hidden = false, ref }: Props) {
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
  const [rangeBefore, setRangeBefore] = useState<{ from: string; to: string } | null>(null)
  const [round, setRound] = useState(0)
  const [before, setBefore] = useState<string | null>(null)
  const [answer, setAnswer] = useState<{ task: ExploreAiTask; model: string; usage: AssistAnswer['usage']; estimate: number | null } | null>(null)
  const answerId = useAnswerId(JSON.stringify([say, round, answer?.usage?.prompt_tokens ?? 0, answer?.usage?.completion_tokens ?? 0]))
  // a press is one at a time, and this says so at once
  const working = useRef(false)
  // why the last answer put no query in, and the words to ask again once the store has changed
  // `count`: the question a chosen query is counted for, when the answer itself put none in
  const [held, setHeld] = useState<(Held & { expr?: string; count?: string }) | null>(null)
  const again = useRef<{ store: QueryStore; cluster: string; text: string } | null>(null)
  // where the page is now: an answer asked of another store or cluster is dropped
  const at = useRef({ store, cluster, draft, range, onRange })
  at.current = { store, cluster, draft, range, onRange }
  // the query the AI last put in: another one of its own on top of it leaves what Undo goes back to
  const ai = useRef<string | null>(null)
  const putAi = (query: string) => {
    const now = at.current.draft
    setBefore((b) => (b !== null && now === ai.current ? b : now))
    ai.current = query
    put(query)
  }
  const left = () => at.current.store !== store || at.current.cluster !== cluster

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
    setRangeBefore(null)
    try {
      const expr = fresh ? '' : draft
      // the names, the namespace list and the log levels are read side by side; a fix is often pressed with an empty line:
      // the query and why it failed rank the names then
      const scoping = queryScope(queryClient, cluster, obs, store)
      const prometheus = store === 'prometheus'
      const [metric, read, scope, levels] = await Promise.all([
        prometheus && source.metricNames
          ? scoping.then((s) => findMetricNames(source.metricNames!, asked.trim() || draft, { namespaces: s.namespaces, clusters: clusterWords(clusters), cached: source.cachedMetrics?.() ?? null, limit: METRIC_NAMES_MAX }))
          : null,
        prometheus ? null : attributeNamesFor(source, asked.trim() || `${draft} ${error}`),
        scoping,
        source.levels?.().catch((err): Levels => ({ lines: 0, with_level: 0, name: '', kind: '', values: [], metadata_names: [], filters: {}, text_filters: {}, unclassified: [], failed: (err as Error).message || 'failed' })),
      ])
      const state = (missing?: boolean, failed?: string, held?: number) => (missing ? 'none' as const : failed && !held ? 'failed' as const : 'ok' as const)
      let lists: FactList[] = []
      if (metric) lists.push({ of: 'metrics', ref: 'A', state: state(metric.missing, metric.failed, metric.names.length), cut: metric.cut, looked_for: metric.words })
      if (read) lists.push({ of: 'labels', ref: 'A', state: state(read.missing, read.failed, read.names.length), cut: read.cut })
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
      const facts = factsOf({
        timeZone, namespace, text: asked, cluster, clusters, stores: storeFacts(obs), lists, levels,
        result: !fresh && empty ? { ref: 'A', rows: 0 } : undefined, drawn: fresh || empty ? undefined : drawn,
      })
      const body = { task, text: asked, store, kind, expr, error: fresh ? '' : error, empty: !fresh && empty, answers: given, range, names, labels, tries: triesOf(tries, key), lang: uiLang(), scope, facts }
      // the namespace names are checked by the server and are no input of the model
      const estimate = estimateInputTokens({ ...exploreAiBody(body), namespaces: undefined })
      if (left()) return
      const r = await exploreAsk((b) => postAssist(b, { cluster }), body)
      if (left()) return
      setRound((n) => n + 1)
      setAnswer({ task, model: r.model, usage: r.usage, estimate })
      if (r.unreadable) setFailure(UNREADABLE_ANSWER)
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
          if (query) {
            // as the box is now: the person may have typed while the answer was awaited
            putAi(query)
            setTries((n) => applied(n, key))
            if (fits.includes('unsure')) notes.push(t('dashboards.ai.languageUnsure'))
          }
          // the range of the page as it is now: the person may have run another query while the answer was awaited
          if (r.range && at.current.onRange) {
            setRangeBefore(at.current.range)
            at.current.onRange(r.range.from, r.range.to)
            notes.push(t('dashboards.explore.ai.rangeSet', { from: r.range.from, to: r.range.to, interpolation: { escapeValue: false } }))
          }
          const checked = query ?? r.fill?.expr
          if (checked && r.unchecked) {
            const { missing, unknown } = await checkUnchecked(queryClient, cluster, r.unchecked)
            if (left()) return
            if (unknown.length > 0) notes.push(scope.namespaces ? t('dashboards.ai.namespaceUnchecked', { name: unknown.join(', ') }) : t('dashboards.ai.namespaceUnread'))
            if (missing.length > 0) notes.push(t('dashboards.ai.namespaceNotListed', { name: missing.join(', ') }))
            if (missing.length > 0 && shared) notes.push(t('dashboards.ai.namespaceShared'))
          } else if (checked && (!scope.namespaces || r.without?.includes('namespaces')) && readsNamespace(checked, obs.logs.names.namespace)) notes.push(t('dashboards.ai.namespaceUnread'))
          if (r.unfilled.length > 0 && !r.fill) notes.push(t('dashboards.ai.unfilled', { names: r.unfilled.join(', '), interpolation: { escapeValue: false } }))
          if (r.dropped > 0) notes.push(t('dashboards.ai.dropped', { count: r.dropped }))
          const kept = r.expr ? r.kept : undefined
          const fill = r.fill && [{ ref_id: 'A', ...r.fill }]
          if (r.namespaces || kept || r.store || fill) setHeld({ namespaces: r.namespaces, fill, kept, store: r.store, put: !!query, shared, expr: query || undefined, count: query ? undefined : key })
          // the sentence of an answer that was held back or not put in speaks of a query that is not there
          if (!r.namespaces && (query || (!r.queried && (r.range || (!r.store && !r.proposed))))) setSay(r.say)
          setAsks(r.asks)
          // the model asks for more names of a cut list: they are read now, and asking again is the person's press
          const found = await lookFor(r.lookFor, lists, async (w) => (
            w.list === 'metrics' && source.metricNames ? source.metricNames(w.word) : w.list === 'labels' && source.attributeRead ? source.attributeRead() : { names: [] }
          ), { metrics: names, labels })
          if (left()) return
          const offered = lookNotices(found).map((n): ShownNotice => (
            n.id.startsWith('names_found') ? { ...n, action: { id: 'useNames', run: () => void askNow.current(task, asked, fresh, given, found) } } : n
          ))
          const cutUnsaid = !query && metric?.cut && ![...r.notices, ...offered].some((n) => n.id === 'list_cut')
          setTold([
            ...r.notices, ...levelNotices, ...offered,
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
    setHeld(null)
    setAsks([])
    // what Undo would go back to was of the other store
    setBefore(null)
    setRangeBefore(null)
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
    again.current = { store: next, cluster, text }
    onStore(next)
  }

  const write = (asked: string) => {
    setText(asked)
    // the line may be hidden by the Builder mode until the page has put Code back
    setTimeout(() => input.current?.focus(), 0)
    if (!mayTry(tries, keyOf(asked))) return setHint(t('dashboards.explore.ai.tryLimit'))
    void ask('write_query', asked)
  }
  useImperativeHandle(ref, () => ({ write }))
  if (!aiOn || !mayWrite) return null

  const submit = () => {
    if (!text.trim()) {
      setHint(t('dashboards.explore.ai.askEmpty'))
      input.current?.focus()
      return
    }
    if (!mayTry(tries, keyOf(text))) return setHint(t('dashboards.explore.ai.tryLimit'))
    void ask('write_query')
  }
  const limited = !mayTry(tries, keyOf(text))
  const fixShown = (!!error || empty) && !!draft.trim()
  const status = hint || failure || say || held || asks.length > 0 || notices.length > 0 || answer || fixShown || before !== null || rangeBefore !== null
  return (
    <section className="col-span-2 mt-1 grid grid-cols-subgrid gap-x-2 gap-y-1" aria-label={t('dashboards.explore.ai.title')} hidden={hidden} data-testid="explore-ai">
      <form className="col-span-2 grid grid-cols-subgrid items-start gap-y-1" onSubmit={(e) => { e.preventDefault(); submit() }}>
        <label htmlFor={inputId} className={LABEL} data-testid="explore-ai-label">{t('dashboards.explore.ai.askLabel')}</label>
        <span aria-hidden />
        <TextField ref={input} id={inputId} size="small" value={text} maxLength={1000} onChange={(e) => { setText(e.target.value); setHint('') }} placeholder={t(`dashboards.explore.ai.askPlaceholder.${questionGroup(store)}`)} className="font-normal" data-testid="explore-ai-text" />
        <ActionButton type="submit" size="small" className="w-full" disabled={busy} progressWords loading={busy} data-testid="explore-ai-write">
          {busy ? t('dashboards.ai.working') : t('dashboards.ai.writeQuery')}
        </ActionButton>
      </form>
      {status && (
        <div className="col-span-2 mt-1 flex flex-col gap-2" data-testid="explore-ai-status">
          {(fixShown || before !== null || rangeBefore !== null) && (
            <div className="flex flex-wrap items-center gap-2">
              {fixShown && (
                <ActionButton size="xsmall" disabled={busy || limited} title={limited ? t('dashboards.explore.ai.tryLimit') : undefined} onClick={() => void ask('fix_query')} data-testid="explore-ai-fix">
                  {t('dashboards.ai.fix')}
                </ActionButton>
              )}
              {(before !== null || rangeBefore !== null) && (
                <ActionButton
                  size="xsmall"
                  onClick={() => {
                    if (before !== null) {
                      const changed = draft !== wrote.current
                      put(before)
                      setBefore(changed ? draft : null)
                    }
                    if (rangeBefore) onRange?.(rangeBefore.from, rangeBefore.to)
                    setRangeBefore(null)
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
          {hint && <p role="status" className="text-xs text-fg-neutral-muted" data-testid="explore-ai-hint">{hint}</p>}
          {failure && <p role="alert" className="text-xs text-fg-critical" data-testid="explore-ai-failure">{failure === UNREADABLE_ANSWER ? t('dashboards.ai.unreadable') : failure === OTHER_LANGUAGE ? t('dashboards.ai.otherLanguage') : t('dashboards.ai.failed', { reason: failure })}</p>}
          {notices.map((n) => <p key={n} role="status" className="text-xs text-fg-neutral-muted" data-testid="explore-ai-notice">{n}</p>)}
          {say && <p className="text-sm text-fg-neutral wrap-anywhere" data-testid="explore-ai-say">{say}</p>}
          <AskChoices asks={asks} answers={answers} onChoose={choose} load={loadNames} busy={busy} onSubmit={() => { input.current?.focus(); void ask(last.current.task, last.current.text, last.current.fresh, answers) }} />
          {held && (
            <NotPut
              // the kept line and its swap speak of the query as put in: none once the box was edited
              held={held.kept && draft !== held.expr ? { ...held, kept: undefined } : held}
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
// same screen; nothing is run.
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
