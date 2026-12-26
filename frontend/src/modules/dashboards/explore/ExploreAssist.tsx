import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { client } from '@/services/api/client'
import { uiLang } from '@/utils/uiLang'
import type { AssistAnswer } from '../ai/assist'
import { UNREADABLE_ANSWER } from '../ai/useAssist'
import { NotPut, type Held } from '../ai/NotPut'
import { queryScope, storeOfSignal, type StoreSignal } from '../ai/queryScope'
import type { ObsSources } from '@/utils/obsSources'
import { ActionButton } from '@/components/ui/ActionButton'
import { TextField } from '@/components/ui/TextField'
import { LABEL } from './controls'
import type { QueryStore } from './completion'
import { attributeNamesFor, exploreAiBody, exploreAsk, mayAsk, metricNamesFor, questionGroup, type ExploreAiTask } from './exploreAi'
import { answerFit } from './answerLanguage'
import { AnswerMarks, TokenLine } from '../ai/AnswerParts'
import { useAnswerId } from '../ai/useAnswerId'
import { estimateInputTokens } from '../ai/tokens'
import { chipShown, QUESTION_NEEDS } from './metricChips'
import type { CachedNames, CompletionSource } from './source'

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
export default function ExploreAssist({ aiOn, mayWrite, cluster, store, kind, draft, onDraft, error, range, source, obs, onStore, hidden = false, ref }: Props) {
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
  const [tries, setTries] = useState(0)
  const [before, setBefore] = useState<string | null>(null)
  const [answer, setAnswer] = useState<{ task: ExploreAiTask; model: string; usage: AssistAnswer['usage']; estimate: number | null } | null>(null)
  const answerId = useAnswerId(JSON.stringify([say, tries, answer?.usage?.prompt_tokens ?? 0, answer?.usage?.completion_tokens ?? 0]))
  // a press is one at a time, and this says so at once
  const working = useRef(false)
  // why the last answer put no query in, and the words to ask again once the store has changed
  const [held, setHeld] = useState<(Held & { expr?: string }) | null>(null)
  const again = useRef<{ store: QueryStore; cluster: string; text: string } | null>(null)
  // where the page is now: an answer asked of another store or cluster is dropped
  const at = useRef({ store, cluster })
  at.current = { store, cluster }
  const left = () => at.current.store !== store || at.current.cluster !== cluster

  // `fresh`: asked in a store the box's query is not of, which is left out
  const ask = async (task: ExploreAiTask, asked = text, fresh = false) => {
    if (working.current || !mayAsk(tries)) return
    working.current = true
    setBusy(true)
    setFailure('')
    setHint('')
    setSay('')
    setNotices([])
    setAnswer(null)
    setHeld(null)
    try {
      const names = store === 'prometheus' ? await metricNamesFor(source, asked) : []
      // a fix is often pressed with an empty line: the query and why it failed rank the names then
      const read = store === 'prometheus' ? { names: [], failed: '' } : await attributeNamesFor(source, asked.trim() || `${draft} ${error}`)
      const labels = read.names
      const notes = read.failed ? [t('dashboards.ai.namesUnread', { reason: read.failed })] : []
      const scope = await queryScope(queryClient, cluster, obs, store)
      const expr = fresh ? '' : draft
      const body = { task, text: asked, store, kind, expr, error: fresh ? '' : error, range, names, labels, tries, lang: uiLang(), scope }
      // the namespace names are checked by the server and are no input of the model
      const estimate = estimateInputTokens({ ...exploreAiBody(body), namespaces: undefined })
      if (left()) return
      const r = await exploreAsk(
        async (b) => (await client.post<AssistAnswer>('/ai/screen-assist', b, { headers: { 'X-Cluster-Name': cluster }, timeout: 90_000 })).data,
        body,
      )
      setTries(r.tries)
      if (left()) return
      setAnswer({ task, model: r.model, usage: r.usage, estimate })
      if (r.unreadable) setFailure(UNREADABLE_ANSWER)
      else {
        // the language of every query the answer carries, held back or not
        const fits = await Promise.all([...(r.namespaces ?? []).map((q) => q.expr), ...(r.expr ? [r.expr] : [])].map((q) => answerFit(store, q)))
        if (left()) return
        if (fits.includes('other')) setFailure(OTHER_LANGUAGE)
        else {
          if (r.expr) {
            setBefore(draft)
            onDraft(r.expr)
            if (fits.includes('unsure')) notes.push(t('dashboards.ai.languageUnsure'))
            if (r.unchecked) notes.push(t('dashboards.ai.namespaceUnchecked', { name: r.unchecked.join(', ') }))
            else if (!scope.namespaces && /namespace/i.test(r.expr)) notes.push(t('dashboards.ai.namespaceUnread'))
          }
          const kept = r.expr ? r.kept : undefined
          if (r.namespaces || kept || r.store) setHeld({ namespaces: r.namespaces, kept, store: r.store, put: !!r.expr, expr: r.expr || undefined })
          // the sentence of an answer that was held back speaks of a query that is not there
          if (!r.namespaces && (r.expr || !r.store)) setSay(r.say)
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

  // what was held back was of the store and cluster it was asked in
  useEffect(() => {
    setHeld(null)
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
    if (!mayAsk(tries)) return setHint(t('dashboards.ai.tryLimit'))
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
    if (!mayAsk(tries)) return setHint(t('dashboards.ai.tryLimit'))
    void ask('write_query')
  }
  const limited = !mayAsk(tries)
  const fixShown = !!error && !!draft.trim()
  const status = hint || failure || say || held || notices.length > 0 || answer || fixShown || before !== null
  return (
    <section className="col-span-2 mt-1 grid grid-cols-subgrid gap-x-2 gap-y-1" aria-label={t('dashboards.explore.ai.title')} hidden={hidden} data-testid="explore-ai">
      <form className="col-span-2 grid grid-cols-subgrid items-start gap-y-1" onSubmit={(e) => { e.preventDefault(); submit() }}>
        <label htmlFor={inputId} className={LABEL} data-testid="explore-ai-label">{t('dashboards.explore.ai.askLabel')}</label>
        <span aria-hidden />
        <TextField ref={input} id={inputId} size="small" value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} placeholder={t(`dashboards.explore.ai.askPlaceholder.${questionGroup(store)}`)} className="font-normal" data-testid="explore-ai-text" />
        <ActionButton type="submit" size="small" className="w-full" disabled={busy} progressWords loading={busy} data-testid="explore-ai-write">
          {busy ? t('dashboards.ai.working') : t('dashboards.ai.writeQuery')}
        </ActionButton>
      </form>
      {status && (
        <div className="col-span-2 mt-1 flex flex-col gap-2" data-testid="explore-ai-status">
          {(fixShown || before !== null) && (
            <div className="flex flex-wrap items-center gap-2">
              {fixShown && (
                <ActionButton size="xsmall" disabled={busy || limited} title={limited ? t('dashboards.ai.tryLimit') : undefined} onClick={() => void ask('fix_query')} data-testid="explore-ai-fix">
                  {t('dashboards.ai.fix')}
                </ActionButton>
              )}
              {before !== null && (
                <ActionButton size="xsmall" onClick={() => { onDraft(before); setBefore(null); setSay(''); if (held?.kept) setHeld(null) }} data-testid="explore-ai-undo">{t('dashboards.ai.undo')}</ActionButton>
              )}
            </div>
          )}
          {hint && <p role="status" className="text-xs text-fg-neutral-muted" data-testid="explore-ai-hint">{hint}</p>}
          {failure && <p role="alert" className="text-xs text-fg-critical" data-testid="explore-ai-failure">{failure === UNREADABLE_ANSWER ? t('dashboards.ai.unreadable') : failure === OTHER_LANGUAGE ? t('dashboards.ai.otherLanguage') : t('dashboards.ai.failed', { reason: failure })}</p>}
          {notices.map((n) => <p key={n} role="status" className="text-xs text-fg-neutral-muted" data-testid="explore-ai-notice">{n}</p>)}
          {say && <p className="text-sm text-fg-neutral wrap-anywhere" data-testid="explore-ai-say">{say}</p>}
          {held && (
            <NotPut
              // the kept line and its swap speak of the query as put in: none once the box was edited
              held={held.kept && draft !== held.expr ? { ...held, kept: undefined } : held}
              disabled={busy}
              // a swap of a kept name is one more change of the answer: Undo still goes back to what was typed
              onQuery={(_, q) => { if (!held.kept) setBefore(draft); onDraft(q); setHeld(null) }}
              onStore={onStore && text.trim() && !limited ? searchIn : undefined}
            />
          )}
          {answer && <TokenLine estimate={answer.estimate} usage={answer.usage} model={answer.model} />}
          {answer && say && !busy && (
            <AnswerMarks key={answerId} surface="explore" task={answer.task} cluster={cluster} dashboardId="" answerId={answerId} model={answer.model} />
          )}
        </div>
      )}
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
