import { useId, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { useTranslation } from 'react-i18next'

import { client } from '@/services/api/client'
import { uiLang } from '@/utils/uiLang'
import type { AssistAnswer } from '../ai/assist'
import { UNREADABLE_ANSWER } from '../ai/useAssist'
import { inputClass } from '../edit/formText'
import { CTL, LABEL } from './controls'
import type { QueryStore } from './completion'
import { exploreAiBody, exploreAsk, mayAsk, metricNamesFor, questionGroup, type ExploreAiTask } from './exploreAi'
import { AnswerMarks, TokenLine } from '../ai/AnswerParts'
import { useAnswerId } from '../ai/useAnswerId'
import { estimateInputTokens } from '../ai/tokens'
import { chipShown, QUESTION_NEEDS } from './metricChips'
import type { CachedNames, CompletionSource } from './source'

// the same box as every control, one step larger text so the query and the question read alike (DESIGN: input text sm)
const AI_INPUT = inputClass.replace('text-xs', 'text-sm')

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
  // the Builder mode of the card hides the AI line and keeps its state
  hidden?: boolean
  ref?: Ref<ExploreAssistHandle>
}

export interface ExploreAssistHandle {
  // asks the AI to write a query for this text, as "Write the query" does
  write: (text: string) => void
}

// The AI under Explore's query box. "Write the query" and "Fix with AI" make one request each, when pressed, and put the
// query they get in the box: it is not run and nothing is saved; an example question of the empty result asks the same
// way (`write`). Where the AI is off or not granted, nothing of it is drawn.
export default function ExploreAssist({ aiOn, mayWrite, cluster, store, kind, draft, onDraft, error, range, source, hidden = false, ref }: Props) {
  const { t } = useTranslation()
  const inputId = useId()
  const input = useRef<HTMLInputElement>(null)
  const [hint, setHint] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [say, setSay] = useState('')
  const [failure, setFailure] = useState('')
  const [tries, setTries] = useState(0)
  const [before, setBefore] = useState<string | null>(null)
  const [answer, setAnswer] = useState<{ task: ExploreAiTask; model: string; usage: AssistAnswer['usage']; estimate: number | null } | null>(null)
  const answerId = useAnswerId(JSON.stringify([say, tries, answer?.usage?.prompt_tokens ?? 0, answer?.usage?.completion_tokens ?? 0]))
  // a press is one at a time, and this says so at once
  const working = useRef(false)

  const ask = async (task: ExploreAiTask, asked = text) => {
    if (working.current || !mayAsk(tries)) return
    working.current = true
    setBusy(true)
    setFailure('')
    setHint('')
    setSay('')
    setAnswer(null)
    try {
      const names = store === 'prometheus' ? await metricNamesFor(source, asked) : []
      const body = { task, text: asked, store, kind, expr: draft, error, range, names, tries, lang: uiLang() }
      const estimate = estimateInputTokens(exploreAiBody(body))
      const r = await exploreAsk(
        async (b) => (await client.post<AssistAnswer>('/ai/screen-assist', b, { headers: { 'X-Cluster-Name': cluster }, timeout: 90_000 })).data,
        body,
      )
      setAnswer({ task, model: r.model, usage: r.usage, estimate })
      setTries(r.tries)
      if (r.unreadable) setFailure(UNREADABLE_ANSWER)
      else if (r.expr) {
        setBefore(draft)
        onDraft(r.expr)
        setSay(r.say)
      } else setSay(r.say)
    } catch (err) {
      const e = err as { response?: { data?: { detail?: unknown } }; message?: string }
      const detail = e.response?.data?.detail
      setFailure(typeof detail === 'string' && detail ? detail : e.message || 'failed')
    } finally {
      working.current = false
      setBusy(false)
    }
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
  const status = hint || failure || say || answer || fixShown || before !== null
  return (
    <section className="col-span-2 mt-1 grid grid-cols-subgrid gap-x-2 gap-y-1" aria-label={t('dashboards.explore.ai.title')} hidden={hidden} data-testid="explore-ai">
      <form className="col-span-2 grid grid-cols-subgrid items-start gap-y-1" onSubmit={(e) => { e.preventDefault(); submit() }}>
        <label htmlFor={inputId} className={LABEL} data-testid="explore-ai-label">{t('dashboards.explore.ai.askLabel')}</label>
        <span aria-hidden />
        <input ref={input} id={inputId} type="text" value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} placeholder={t(`dashboards.explore.ai.askPlaceholder.${questionGroup(store)}`)} className={`${AI_INPUT} font-normal`} data-testid="explore-ai-text" />
        <button type="submit" className={`${CTL} btn-field w-full justify-center`} disabled={busy} data-testid="explore-ai-write">
          {busy ? t('dashboards.ai.working') : t('dashboards.ai.writeQuery')}
        </button>
      </form>
      {status && (
        <div className="col-span-2 mt-1 flex flex-col gap-2" data-testid="explore-ai-status">
          {(fixShown || before !== null) && (
            <div className="flex flex-wrap items-center gap-2">
              {fixShown && (
                <button type="button" className={CTL} disabled={busy || limited} title={limited ? t('dashboards.ai.tryLimit') : undefined} onClick={() => void ask('fix_query')} data-testid="explore-ai-fix">
                  {t('dashboards.ai.fix')}
                </button>
              )}
              {before !== null && (
                <button type="button" className={CTL} onClick={() => { onDraft(before); setBefore(null); setSay('') }} data-testid="explore-ai-undo">{t('dashboards.ai.undo')}</button>
              )}
            </div>
          )}
          {hint && <p role="status" className="text-xs text-slate-300" data-testid="explore-ai-hint">{hint}</p>}
          {failure && <p role="alert" className="text-xs text-notice-text-failed" data-testid="explore-ai-failure">{failure === UNREADABLE_ANSWER ? t('dashboards.ai.unreadable') : t('dashboards.ai.failed', { reason: failure })}</p>}
          {say && <p className="text-sm text-ink wrap-anywhere" data-testid="explore-ai-say">{say}</p>}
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
      <p id={captionId} className="text-xs text-slate-400">{t('dashboards.explore.ai.examples')}</p>
      <ul className="flex flex-wrap gap-2" aria-labelledby={captionId}>
        {shown.map((k) => (
          <li key={k}>
            <button type="button" className={CTL} onClick={() => onPick(t(`dashboards.explore.ai.q.${group}.${k}`))} data-testid={`explore-ai-q-${k}`}>
              {t(`dashboards.explore.ai.q.${group}.${k}`)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
