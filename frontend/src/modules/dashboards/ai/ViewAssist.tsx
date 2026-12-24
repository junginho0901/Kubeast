import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

import { ModalFrame } from '@/components/ModalFrame'
import { modalButton } from '@/components/modalStyles'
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
    <ModalFrame
      size="lg"
      title={heading ?? t('dashboards.ai.explainTitle', { title: input.title, interpolation: { escapeValue: false } })}
      onClose={onClose}
      busy={e.busy}
      testId="view-explain"
      footer={<button type="button" className={modalButton.cancel} onClick={onClose} disabled={e.busy}>{t('common.close', { defaultValue: 'Close' })}</button>}
    >
      <div className="flex flex-col gap-2">
        {note && <p className="text-xs text-slate-400" data-testid="view-explain-note">{note}</p>}
        {e.busy && <p className="text-xs text-slate-400" role="status">{t('dashboards.ai.working')}</p>}
        {e.failure && <p role="alert" className="text-xs text-notice-text-failed" data-testid="view-explain-failure">{t('dashboards.ai.failed', { reason: e.failure })}</p>}
        {e.explanation && <ReadReport summary={e.readSummary} />}
        {e.explanation && <p className="whitespace-pre-wrap text-sm text-ink [overflow-wrap:anywhere]" data-testid="view-explain-text">{e.explanation}</p>}
        {e.explanation && <EvidenceLines evidence={e.evidence} />}
        <TokenLine estimate={e.estimate} usage={e.usage} model={e.model} />
        {!e.busy && e.explanation && (
          <AnswerMarks key={answerId} surface="view" task="explain_panel" cluster={input.cluster} dashboardId={input.dashboardId} answerId={answerId} model={e.model} />
        )}
      </div>
    </ModalFrame>
  )
}
