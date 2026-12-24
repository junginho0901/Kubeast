import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Callout } from '@/components/ui/Callout'
import { Field } from '@/components/ui/Field'
import { TextField } from '@/components/ui/TextField'
import { client } from '@/services/api/client'
import { uiLang } from '@/utils/uiLang'
import type { VariableForm } from '../edit/draft'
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

// "Draft with AI" in the variable form: one press, one request with the person's words and the label and metric names the
// form's builder already holds (never a value); the draft fills the form, one Undo puts the form back, nothing is saved.
export default function VariableAiDraft({ cluster, scopeCluster, form, setForm, context, dashboardId = '', ensure }: {
  // asks the form's builder for the label and metric names it will hold (at most once each): called when the person starts typing
  ensure?: () => void
  cluster: string
  scopeCluster: string
  form: VariableForm
  setForm: (f: VariableForm) => void
  context: DraftContext
  dashboardId?: string
}) {
  const { t } = useTranslation()
  const access = useViewAssistAccess(cluster, scopeCluster)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [say, setSay] = useState('')
  const [failure, setFailure] = useState('')
  const [summary, setSummary] = useState('')
  const [answer, setAnswer] = useState<AssistAnswer | null>(null)
  const [estimate, setEstimate] = useState<number | null>(null)
  // what the draft changed, for the one undo (a field the person changed since stays theirs)
  const applied = useRef<DraftApplied['applied']>([])
  // the form as it is now: the answer comes some seconds after the press, and the person goes on in the form meanwhile
  const latest = useRef(form)
  latest.current = form
  const working = useRef(false)
  if (!access.fix) return null
  const run = async () => {
    if (working.current || !text.trim()) return
    working.current = true
    const pressed = form
    setBusy(true)
    setFailure('')
    setSay('')
    setSummary('')
    try {
      const body = {
        task: 'draft_variable', text: text.slice(0, 1000), actions: ['draft_variable'], metrics: context.metrics.slice(0, 200), labels: context.labels.slice(0, 100),
        note: { taken_names: context.otherNames.slice(0, 40), current_name: form.name }, answers: {}, dashboard_id: dashboardId, tries: 0, lang: uiLang(),
      }
      setEstimate(estimateInputTokens(body))
      const { data } = await client.post<AssistAnswer>('/ai/screen-assist', body, { headers: { 'X-Cluster-Name': cluster }, timeout: 90_000 })
      setAnswer(data)
      if (data.invalid) { setFailure(t('dashboards.ai.unreadable')); return }
      setSay(data.say)
      const first = data.actions[0]
      if (!first) return
      const done = draftVariable(first, latest.current, context)
      if ('refused' in done) { setFailure(t('dashboards.ai.cells.draftRefused', { reason: t(`dashboards.ai.cells.refused.${done.refused}`, { defaultValue: done.refused }) })); return }
      const put = applyDraft(latest.current, pressed, done.patch)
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
  return (
    <Callout tone="magic" data-testid="variable-ai">
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-end gap-2">
        <Field className="flex-1" label={t('dashboards.ai.cells.variableAsk')}>
          {(ids) => <TextField {...ids} size="small" value={text} maxLength={1000} onFocus={ensure} onChange={(e) => setText(e.target.value)} placeholder={t('dashboards.ai.cells.variablePlaceholder')} data-testid="variable-ai-text" />}
        </Field>
        <ActionButton size="small" loading={busy} disabled={busy || !text.trim()} onClick={() => void run()} data-testid="variable-ai-draft">{t('dashboards.ai.cells.draftVariable')}</ActionButton>
      </div>
      {busy && <p className="text-xs text-fg-neutral-muted" role="status">{t('dashboards.ai.working')}</p>}
      {failure && <p role="alert" className="text-xs text-fg-critical" data-testid="variable-ai-failure">{failure}</p>}
      {say && <p className="text-sm text-fg-neutral [overflow-wrap:anywhere]" data-testid="variable-ai-say">{say}</p>}
      {summary && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-fg-neutral" data-testid="variable-ai-done">
          <span className="font-mono [overflow-wrap:anywhere]">{summary}</span>
          <ActionButton size="xsmall" onClick={() => { setForm(undoDraft(latest.current, applied.current)); applied.current = []; setSummary('') }} data-testid="variable-ai-undo">{t('dashboards.ai.undo')}</ActionButton>
          <span className="text-fg-neutral-muted">{t('dashboards.ai.cells.draftNotSaved')}</span>
        </div>
      )}
      {(say || failure) && <TokenLine estimate={estimate} usage={answer?.usage} model={answer?.model} />}
    </div>
    </Callout>
  )
}
