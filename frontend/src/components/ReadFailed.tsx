import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { ResultSection } from '@/components/ui/ResultSection'
import { failureText } from '@/utils/failureText'

// In place of a list's empty words when its read failed: an empty list would say there is none.
// `title` replaces the words for a read of something that is not a list.
export function ReadFailed({ error, onRetry, title, ...rest }: { error: unknown; onRetry: () => void; title?: string; 'data-testid': string }) {
  const { t } = useTranslation()
  return (
    <ResultSection
      {...rest}
      size="small"
      tone="critical"
      title={title ?? t('common.readFailed', { defaultValue: 'Could not read the list: {{reason}}', reason: failureText(error) })}
      action={<ActionButton size="small" onClick={onRetry}>{t('common.retry', { defaultValue: 'Retry' })}</ActionButton>}
    />
  )
}
