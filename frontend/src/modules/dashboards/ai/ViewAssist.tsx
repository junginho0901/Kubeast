import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { Dialog } from '@/components/ui/Dialog'
import { AnswerMarks, EvidenceLines, TokenLine } from './AnswerParts'
import { useAnswerId } from './useAnswerId'
import { ReadReport } from './AssistParts'
import { useViewExplain, type ExplainInput } from './useViewAssist'

// "Explain this panel" on the dashboard's view: a window that makes the one request when it opens (the person pressed the
// menu item) and shows the explanation with what the server read folded under it. It changes nothing.
export default function ViewExplain({ input, heading, note, onClose }: { input: ExplainInput; heading?: string; note?: string; onClose: () => void }) {
  const { t } = useTranslation()
  const e = useViewExplain(input)
  const { run } = e
  const answerId = useAnswerId(e.explanation)
  useEffect(() => { void run() }, [run])
  return (
    <Dialog
      size="lg"
      title={heading ?? t('dashboards.ai.explainTitle', { title: input.title, interpolation: { escapeValue: false } })}
      onClose={onClose}
      busy={e.busy}
      testId="view-explain"
      footer={<ActionButton size="small" className="hit-area-40" onClick={onClose} disabled={e.busy}>{t('common.close', { defaultValue: 'Close' })}</ActionButton>}
    >
      <div className="flex flex-col gap-2">
        {note && <p className="text-xs text-fg-neutral-muted" data-testid="view-explain-note">{note}</p>}
        {e.busy && <p className="text-xs text-fg-neutral-muted" role="status">{t('dashboards.ai.working')}</p>}
        {e.failure && <p role="alert" className="text-xs text-fg-critical" data-testid="view-explain-failure">{t('dashboards.ai.failed', { reason: e.failure })}</p>}
        {e.unreadable && <p role="alert" className="text-xs text-fg-critical" data-testid="view-explain-unreadable">{t('dashboards.aiDraftView.unreadable')}</p>}
        {e.notAsked && <p role="status" className="text-xs text-fg-neutral-muted" data-testid="view-explain-not-asked">{e.notAsked.length > 0 ? t('dashboards.aiDraftView.notAsked', { refs: e.notAsked.join(', ') }) : t('dashboards.aiDraftView.notAskedNoQuery')}</p>}
        {e.serverNotRead && (
          <div className="flex flex-col gap-1 text-xs text-fg-neutral-muted" role="status" data-testid="view-explain-server-not-read">
            <p>{t('dashboards.aiDraftView.serverNotRead')}</p>
            <ul className="flex flex-col gap-0.5 font-mono [overflow-wrap:anywhere]" data-testid="view-explain-server-notes">
              {(e.readSummary?.notes ?? []).map((n) => <li key={n}>{n}</li>)}
            </ul>
            {!!e.readSummary?.not_read_over_the_limit?.length && <p>{t('dashboards.ai.notReadLimit', { refs: e.readSummary.not_read_over_the_limit.join(', ') })}</p>}
            {!!e.readSummary?.not_read_other_store_or_hidden?.length && <p>{t('dashboards.ai.notReadOther', { refs: e.readSummary.not_read_other_store_or_hidden.join(', ') })}</p>}
          </div>
        )}
        {e.explanation && <ReadReport summary={e.readSummary} />}
        {e.explanation && <p className="whitespace-pre-wrap text-sm text-fg-neutral [overflow-wrap:anywhere]" data-testid="view-explain-text">{e.explanation}</p>}
        {e.cut && !e.unreadable && <p role="status" className="text-xs text-fg-warning-contrast" data-testid="view-explain-cut">{t('dashboards.aiDraftView.cut')}</p>}
        {e.explanation && <EvidenceLines evidence={e.evidence} />}
        <TokenLine estimate={e.estimate} usage={e.usage} model={e.model} />
        {!e.busy && e.explanation && (
          <AnswerMarks key={answerId} surface="view" task="explain_panel" cluster={input.cluster} dashboardId={input.dashboardId} answerId={answerId} model={e.model} />
        )}
      </div>
    </Dialog>
  )
}
