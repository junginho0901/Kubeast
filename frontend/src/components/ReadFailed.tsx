import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { ResultSection } from '@/components/ui/ResultSection'
import { failureText } from '@/utils/failureText'

// In place of a list's empty words when its read failed: an empty list would say there is none.
export function ReadFailed({ error, onRetry, ...rest }: { error: unknown; onRetry: () => void; 'data-testid': string }) {
  const { t } = useTranslation()
  return (
    <ResultSection
      {...rest}
      size="small"
      tone="critical"
      title={t('common.readFailed', { defaultValue: 'Could not read the list: {{reason}}', reason: failureText(error) })}
      action={<ActionButton size="small" onClick={onRetry}>{t('common.retry', { defaultValue: 'Retry' })}</ActionButton>}
    />
  )
}
