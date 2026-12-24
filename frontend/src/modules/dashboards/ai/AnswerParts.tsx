import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Activity, Database, FileText, ThumbsDown, ThumbsUp, Waypoints } from '@/components/ui/icons'

import { ExploreLinksOf } from '@/components/ChatExploreLinks'
import { ActionButton } from '@/components/ui/ActionButton'
import { turnUsageText } from '@/utils/turnUsage'
import { failureText } from '@/utils/failureText'
import { FEEDBACK_REASONS, sendFeedback, type FeedbackReason, type FeedbackSurface, type FeedbackTask } from './feedback'
import { turnUsageOf, type AnswerUsage } from './tokens'

// The parts under an AI help answer, all drawn from what the server sent and what the screen already holds: where the
// numbers were read (links the server made), the tokens (counted here before the request, reported by the provider
// after), the good-or-bad mark, and the fixed questions of the panel's AI window. Nothing here calls a model.

export interface Evidence { ref_id?: string; store: string; query: string; path: string }

/** The kind of a store as the icon of its evidence line: metrics, logs, traces, else a database. */
function storeKindOf(store: string): 'metrics' | 'logs' | 'traces' | 'other' {
  const s = store.toLowerCase()
  if (s.includes('loki') || s.includes('elastic') || s.includes('opensearch') || s.includes('logs')) return 'logs'
  if (s.includes('tempo') || s.includes('jaeger') || s.includes('zipkin') || s.includes('traces')) return 'traces'
  if (s.includes('prom') || s.includes('victoria') || s.includes('mimir') || s.includes('thanos')) return 'metrics'
  return 'other'
}

const STORE_ICONS = { metrics: Activity, logs: FileText, traces: Waypoints, other: Database } as const

/** Where each number of an explanation was read: the query and its Explore address, from the server's own reads. */
export function EvidenceLines({ evidence }: { evidence: Evidence[] | undefined }) {
  const { t } = useTranslation()
  if (!evidence || evidence.length === 0) return null
  return (
    <section className="flex flex-col gap-1 text-xs text-fg-neutral" aria-label={t('dashboards.ai.evidenceTitle')} data-testid="ai-evidence">
      <h4 className="font-semibold text-fg-neutral">{t('dashboards.ai.evidenceTitle')}</h4>
      <ul className="flex flex-col gap-1">
        {evidence.map((e) => {
          const kind = storeKindOf(e.store)
          const Icon = STORE_ICONS[kind]
          return (
          <li key={e.path} className="flex flex-wrap items-center gap-2" data-testid="ai-evidence-line">
            <span title={e.store} data-testid="ai-evidence-store" data-store-kind={kind}><Icon aria-hidden className="h-3 w-3 shrink-0 text-fg-neutral-muted" /><span className="sr-only">{e.store}</span></span>
            {e.ref_id && <span className="font-mono text-fg-neutral">{e.ref_id}</span>}
            <code className="font-mono [overflow-wrap:anywhere]">{e.query}</code>
            <ExploreLinksOf call={{ explore_links: [e] }} compact />
          </li>
          )
        })}
      </ul>
    </section>
  )
}

/** The tokens of a request: the count made before it was sent, and what the provider reported once it was answered. */
export function TokenLine({ estimate, usage, model }: { estimate: number | null; usage?: AnswerUsage | null; model?: string }) {
  const { t } = useTranslation()
  const shown = turnUsageText(t, turnUsageOf(usage, model))
  if (estimate === null && !shown) return null
  return (
    <p className="flex flex-wrap gap-x-3 text-xs text-fg-neutral-muted" data-testid="ai-tokens">
      {estimate !== null && <span title={t('dashboards.ai.estimateTitle')} data-testid="ai-tokens-estimate">{t('dashboards.ai.estimate', { count: estimate, tokens: estimate.toLocaleString() })}</span>}
      {shown && <span title={shown.title} data-testid="ai-tokens-actual">{shown.text}</span>}
    </p>
  )
}

interface MarksProps {
  surface: FeedbackSurface
  task: FeedbackTask
  cluster: string
  dashboardId: string
  answerId: string
  model?: string
}

/** Good or bad on one answer, and a reason from the list for a bad one; sent when pressed, never on its own. */
export function AnswerMarks({ surface, task, cluster, dashboardId, answerId, model }: MarksProps) {
  const { t } = useTranslation()
  const [value, setValue] = useState<'up' | 'down' | null>(null)
  const [reason, setReason] = useState<FeedbackReason | ''>('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const send = async (v: 'up' | 'down', r: FeedbackReason | '') => {
    if (busy) return
    setBusy(true)
    setFailed(null)
    try {
      await sendFeedback({ cluster, dashboardId, surface, task, answerId, value: v, reason: v === 'down' ? r : '', model })
      setValue(v)
      setReason(v === 'down' ? r : '')
    } catch (e) {
      // the server's reason (a refusal, the day's limit), else the request's own
      setFailed(failureText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col gap-1" data-testid="ai-marks">
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-neutral-muted">
        <span>{t('dashboards.ai.feedback.ask')}</span>
        <ActionButton size="xsmall" disabled={busy} pressed={value === 'up'} onClick={() => void send('up', '')} data-testid="ai-mark-up" prefixIcon={<ThumbsUp aria-hidden className="h-3.5 w-3.5" />}>
          {t('dashboards.ai.feedback.up')}
        </ActionButton>
        <ActionButton size="xsmall" disabled={busy} pressed={value === 'down'} onClick={() => void send('down', value === 'down' ? reason : '')} data-testid="ai-mark-down" prefixIcon={<ThumbsDown aria-hidden className="h-3.5 w-3.5" />}>
          {t('dashboards.ai.feedback.down')}
        </ActionButton>
        {value && failed === null && <span role="status" data-testid="ai-mark-thanks">{t('dashboards.ai.feedback.thanks')} {t('dashboards.ai.feedback.counted')}</span>}
        {failed !== null && <span role="alert" className="text-fg-critical" data-testid="ai-mark-failed">{t('dashboards.ai.feedback.failed', { reason: failed })}</span>}
      </div>
      {value === 'down' && (
        <ul className="flex flex-wrap items-center gap-2 text-xs" aria-label={t('dashboards.ai.feedback.reasonLabel')} data-testid="ai-mark-reasons">
          {FEEDBACK_REASONS.map((r) => (
            <li key={r}>
              <ActionButton size="xsmall" disabled={busy} pressed={reason === r} onClick={() => void send('down', r)} data-testid={`ai-mark-reason-${r}`}>
                {t(`dashboards.ai.feedback.reason.${r}`)}
              </ActionButton>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const PANEL_QUESTIONS = ['a', 'b', 'c'] as const

/** Three fixed questions asked on the same screen: a press hands the question's words to `onAsk`, which makes one request. */
export function PanelQuestions({ onAsk, disabled = false }: { onAsk: (question: string) => void; disabled?: boolean }) {
  const { t } = useTranslation()
  return (
    <ul className="flex flex-wrap gap-2" aria-label={t('dashboards.ai.panelQuestions')} data-testid="ai-panel-questions">
      {PANEL_QUESTIONS.map((k) => (
        <li key={k}>
          <ActionButton size="xsmall" disabled={disabled} onClick={() => onAsk(t(`dashboards.ai.panelQ.${k}`))} data-testid={`ai-panel-q-${k}`}>{t(`dashboards.ai.panelQ.${k}`)}</ActionButton>
        </li>
      ))}
    </ul>
  )
}
