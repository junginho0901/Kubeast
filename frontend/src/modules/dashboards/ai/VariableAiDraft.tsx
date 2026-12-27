import { factsOf, type FactList } from './facts'
import { postAssist } from './postAssist'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Field } from '@/components/ui/Field'
import { TextField } from '@/components/ui/TextField'
import { useClusterList } from '@/hooks/useAccessibleClusterSelection'
import { uiLang } from '@/utils/uiLang'
import type { MetricsAnswer, NamesAnswer } from '../edit/builder/source'
import type { VariableForm } from '../edit/draft'
import { readFailedText } from '../edit/formText'
import type { AssistAnswer } from './assist'
import { estimateInputTokens } from './tokens'
import { TokenLine } from './AnswerParts'
import { applyDraft, draftVariable, undoDraft, type DraftApplied, type DraftContext } from './variableDraft'
import { useViewAssistAccess } from './useViewAssist'

const detailOf = (err: unknown): string => {
  const e = err as { response?: { data?: { detail?: unknown } }; message?: string }
  const detail = e?.response?.data?.detail
  return typeof detail === 'string' && detail ? detail : e?.message || 'failed'
}

// the names one request holds
const LABELS_SENT = 100
const METRICS_SENT = 200

// "Draft with AI" in the variable form: one press, one request with the person's words and the label and metric names the
// form's builder already holds (never a value); the draft fills the form, one Undo puts the form back, nothing is saved.
// how a list of names was read, as the facts say it (the names themselves are the body's `labels` and `metrics`)
function listOf(of: 'labels' | 'metrics', read: NamesAnswer | MetricsAnswer | undefined, max: number): FactList | undefined {
  if (!read) return undefined
  if ('missing' in read && read.missing) return { of, state: 'none' }
  return { of, state: read.failed && read.items.length === 0 ? 'failed' : 'ok', cut: !!(read.failed || read.truncated || read.warnings?.length || read.items.length > max) }
}

export default function VariableAiDraft({ cluster, scopeCluster, form, setForm, context, dashboardId = '', ensure, reading = false, labelRead, metricRead }: {
  // asks the form's builder for the label and metric names it will hold (at most once each): called when the person starts typing
  ensure?: () => void
  // those reads are still on the way (a press waits for them), and how each ended
  reading?: boolean
  labelRead?: NamesAnswer
  metricRead?: MetricsAnswer
  cluster: string
  scopeCluster: string
  form: VariableForm
  setForm: (f: VariableForm) => void
  context: DraftContext
  dashboardId?: string
}) {
  const { t } = useTranslation()
  const access = useViewAssistAccess(cluster, scopeCluster)
  // a cluster's name among the person's words is told as that
  const { data: clusters } = useClusterList()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [say, setSay] = useState('')
  const [failure, setFailure] = useState('')
  // an answer that put nothing in the form, whatever it says: the person may ask again
  const [nothing, setNothing] = useState(false)
  const [summary, setSummary] = useState('')
  const [answer, setAnswer] = useState<AssistAnswer | null>(null)
  const [estimate, setEstimate] = useState<number | null>(null)
  // what the person is told beside the model's sentence: names it was not sent, proposals left out
  const [notes, setNotes] = useState<string[]>([])
  // a press that waits for the names
  const [pending, setPending] = useState<{ pressed: VariableForm; text: string } | null>(null)
  // what the draft changed, for the one undo (a field the person changed since stays theirs)
  const applied = useRef<DraftApplied['applied']>([])
  // the form as it is now: the answer comes some seconds after the press, and the person goes on in the form meanwhile
  const latest = useRef(form)
  latest.current = form
  const working = useRef(false)
  const namesNotes = () => {
    const out: string[] = []
    let cut = false
    for (const [read, max, unread] of [[labelRead, LABELS_SENT, 'labelsUnread'], [metricRead, METRICS_SENT, 'metricsUnread']] as const) {
      if (!read) continue
      // no name at all, whether the read failed or the store gave none (or there is no store): the AI was sent none
      if (read.items.length === 0) out.push(t(`dashboards.aiDraftView.${unread}`, { reason: read.failed ? readFailedText(t, read.failed) : t('dashboards.aiDraftView.gaveNone') }))
      else cut ||= !!(read.failed || read.truncated || read.warnings?.length || read.items.length > max)
    }
    if (cut) out.push(t('dashboards.aiDraftView.namesCut'))
    return out
  }
  const send = async ({ pressed, text }: { pressed: VariableForm; text: string }) => {
    try {
      const body = {
        task: 'draft_variable', text: text.slice(0, 1000), actions: ['draft_variable'], metrics: context.metrics.slice(0, METRICS_SENT), labels: context.labels.slice(0, LABELS_SENT),
        note: { taken_names: context.otherNames.slice(0, 40), current_name: pressed.name }, answers: {}, dashboard_id: dashboardId, tries: 0, lang: uiLang(),
        facts: factsOf({ text, cluster, clusters: Array.isArray(clusters) ? clusters : undefined, lists: [listOf('labels', labelRead, LABELS_SENT), listOf('metrics', metricRead, METRICS_SENT)].flatMap((l) => l ?? []) }),
      }
      setEstimate(estimateInputTokens(body))
      const unsent = namesNotes()
      setNotes(unsent)
      const data = await postAssist(body, { cluster })
      setAnswer(data)
      if (data?.invalid) { setNothing(true); setFailure(t('dashboards.ai.unreadable')); return }
      if (!data || !Array.isArray(data.actions) || typeof data.say !== 'string') { setNothing(true); setFailure(t('dashboards.aiDraftView.unreadable')); return }
      const [first, ...rest] = data.actions
      // one draft fills the form: any other proposal is left out, as those the server's checks refused
      const left = (data.dropped?.length ?? 0) + rest.length
      if (left > 0) setNotes([...unsent, t('dashboards.ai.dropped', { count: left })])
      // the model's sentence may say it filled the form: not shown when a proposal was refused and nothing was put in
      if (!first) {
        setNothing(true)
        if (data.cut) setFailure(t('dashboards.aiDraftView.cutNothing'))
        else if (left === 0) { if (data.say) setSay(data.say); else setFailure(t('dashboards.aiDraftView.unreadable')) }
        return
      }
      const done = draftVariable(first, latest.current, context)
      if ('refused' in done) { setNothing(true); setFailure(t('dashboards.ai.cells.draftRefused', { reason: t(`dashboards.ai.cells.refused.${done.refused}`, { defaultValue: done.refused }) })); return }
      const put = applyDraft(latest.current, pressed, done.patch)
      // every field was changed by the person meanwhile: nothing was filled, so nothing says it was
      if (put.applied.length === 0) { setFailure(t('dashboards.ai.cells.draftKept', { count: put.kept.length })); return }
      setSay(data.say)
      applied.current = put.applied
      setForm(put.next)
      setSummary(done.summary)
      if (put.kept.length > 0) setFailure(t('dashboards.ai.cells.draftKept', { count: put.kept.length }))
    } catch (err) {
      setFailure(t('dashboards.ai.failed', { reason: detailOf(err) }))
    } finally {
      working.current = false
      setBusy(false)
    }
  }
  useEffect(() => {
    if (!pending || reading) return
    setPending(null)
    void send(pending)
    // sent once, with the names as they are on the render the reads ended
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, reading])
  if (!access.fix) return null
  const run = () => {
    if (working.current || !text.trim()) return
    working.current = true
    ensure?.()
    setBusy(true)
    setFailure('')
    setNothing(false)
    setSay('')
    setSummary('')
    setNotes([])
    setAnswer(null)
    setEstimate(null)
    setPending({ pressed: form, text })
  }
  return (
    <Callout tone="magic" data-testid="variable-ai">
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-end gap-2">
        <Field className="flex-1" label={t('dashboards.ai.cells.variableAsk')}>
          {(ids) => <TextField {...ids} size="small" value={text} maxLength={1000} onFocus={ensure} onChange={(e) => setText(e.target.value)} placeholder={t('dashboards.ai.cells.variablePlaceholder')} data-testid="variable-ai-text" />}
        </Field>
        <ActionButton size="small" loading={busy} disabled={busy || !text.trim()} onClick={run} data-testid="variable-ai-draft">{t('dashboards.ai.cells.draftVariable')}</ActionButton>
      </div>
      {busy && <p className="text-xs text-fg-neutral-muted" role="status">{t(pending ? 'dashboards.aiDraftView.reading' : 'dashboards.ai.working')}</p>}
      {notes.length > 0 && <div className="flex flex-col gap-1 text-xs text-fg-warning-contrast" role="status" data-testid="variable-ai-notes">{notes.map((n) => <p key={n}>{n}</p>)}</div>}
      {failure && <p role="alert" className="text-xs text-fg-critical" data-testid="variable-ai-failure">{failure}</p>}
      {say && <p className="text-sm text-fg-neutral [overflow-wrap:anywhere]" data-testid="variable-ai-say">{say}</p>}
      {nothing && !busy && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-fg-neutral-muted" data-testid="variable-ai-nothing">
          <span role="status">{t('dashboards.ai.cells.draftNothing')}</span>
          <ActionButton size="xsmall" disabled={!text.trim()} onClick={run} data-testid="variable-ai-again">{t('dashboards.ai.cells.draftAgain')}</ActionButton>
        </div>
      )}
      {summary && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-fg-neutral" data-testid="variable-ai-done">
          <span className="font-mono [overflow-wrap:anywhere]">{summary}</span>
          <ActionButton size="xsmall" onClick={() => { setForm(undoDraft(latest.current, applied.current)); applied.current = []; setSummary('') }} data-testid="variable-ai-undo">{t('dashboards.ai.undo')}</ActionButton>
          <span className="text-fg-neutral-muted">{t('dashboards.ai.cells.draftNotSaved')}</span>
        </div>
      )}
      {(say || failure || answer) && <TokenLine estimate={estimate} usage={answer?.usage} model={answer?.model} />}
    </div>
    </Callout>
  )
}
