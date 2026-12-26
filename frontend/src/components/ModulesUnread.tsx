import { useTranslation } from 'react-i18next'

import { ActionButton } from '@/components/ui/ActionButton'
import { useAIContext } from '@/hooks/useAIContext'
import { failureFields } from '@/utils/aiContext/readFailure'
import { failureText } from '@/utils/failureText'

// Said while the list of modules on could not be read: their menu lines and addresses are not there, which is not the
// same as off. In the icon rail (compact) the words are for a screen reader and the pointer, and the button stays.
// It takes what its caller read and reads nothing itself: a second reader of a read that failed, mounted by that
// failure, asks again, which takes the failure away and it with it, over and over.
export function ModulesUnread({ error, retry, compact = false }: { error?: unknown; retry?: () => void; compact?: boolean }) {
  const { t } = useTranslation()
  const text = error ? t('networkPath.featuresError', { defaultValue: 'Could not read which features are on: {{reason}}', reason: failureText(error) }) : null
  useAIContext(text ? { source: 'ModulesUnread', summary: text, data: { notice: 'modules_unread', ...failureFields('features', error) } } : null, [text, error])
  if (!text) return null
  return (
    <div role="alert" title={text} data-testid="modules-unread" className={`text-sm text-fg-critical break-words ${compact ? 'px-1 py-1 text-center' : 'px-6 py-2'}`}>
      <p className={compact ? 'sr-only' : undefined}>{text}</p>
      <ActionButton size="xsmall" onClick={retry} data-testid="modules-unread-retry" className="mt-1">
        {t('common.retry', { defaultValue: 'Retry' })}
      </ActionButton>
    </div>
  )
}
