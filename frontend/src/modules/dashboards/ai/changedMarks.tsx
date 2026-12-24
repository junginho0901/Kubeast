import { useTranslation } from 'react-i18next'
import { Badge } from '@/components/ui/Badge'

// The fields the AI changed in the editor's draft are named by keys (query:A, kind, unit, thresholds, size, time; the
// set of them is NO_AI_CHANGES in assist.ts when none): the parts that draw them get the set as a prop and draw this
// sign beside the field's title.

/** The small "AI" sign beside a field the AI changed. */
export function AiMark() {
  const { t } = useTranslation()
  return <Badge tone="informative" title={t('dashboards.ai.markTitle')} data-testid="ai-changed-mark">{t('dashboards.ai.mark')}</Badge>
}
