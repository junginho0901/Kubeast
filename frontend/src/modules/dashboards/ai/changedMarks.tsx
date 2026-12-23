import { useTranslation } from 'react-i18next'

// The fields the AI changed in the editor's draft are named by keys (query:A, kind, unit, thresholds, size, time; the
// set of them is NO_AI_CHANGES in assist.ts when none): the parts that draw them get the set as a prop and draw this
// sign beside the field's title.

/** The small "AI" sign beside a field the AI changed. */
export function AiMark() {
  const { t } = useTranslation()
  return <span className="rounded-md bg-primary-900 px-1.5 py-0.5 text-xs font-semibold text-primary-200" title={t('dashboards.ai.markTitle')} data-testid="ai-changed-mark">{t('dashboards.ai.mark')}</span>
}
