import { useTranslation } from 'react-i18next'

import { CreatedNotice } from '@/components/CreatedNotice'
import { useAIContext } from '@/hooks/useAIContext'
import type { RefreshFailed } from '@/hooks/useRefresh'
import { formatTime, utcTitle } from '@/utils/time'

// Under a page's header while its last Refresh failed (hooks/useRefresh): when, and why — on the page and to the
// floating chat. It does not say the rows are older: a list that follows the cluster live keeps changing whatever its
// Refresh did. Every list page has it there, so it also holds what a Create from YAML made on the page (CreatedNotice).
// A screen that holds one object, not a live list, says in `note` what it still shows (told to the chat with the line)
// and offers the read again with `onRetry`.
export function RefreshFailure({ failure, className = '', note, onRetry, retrying = false }: {
  failure: RefreshFailed | null
  className?: string
  note?: string
  onRetry?: () => void
  retrying?: boolean
}) {
  const { t } = useTranslation()
  const failed = failure
    ? t('common.refreshFailed', {
      defaultValue: 'Refresh failed at {{time}}: {{reason}}',
      time: formatTime(failure.at),
      reason: failure.reason,
    })
    : null
  const text = failed && note ? `${failed} ${note}` : failed
  useAIContext(
    failure && text ? { source: 'RefreshFailure', summary: text, data: { notice: 'refresh_failed', failed_at: failure.at, reason: failure.reason } } : null,
    [text, failure?.at, failure?.reason],
  )
  return (
    <>
      <CreatedNotice />
      {failure && (
        <p role="alert" data-testid="refresh-failed" title={utcTitle(failure.at) ?? undefined} className={`shrink-0 text-sm text-notice-text-failed break-words ${className}`}>
          {text}
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              disabled={retrying}
              data-testid="refresh-failed-retry"
              className="ml-3 rounded-lg border border-control px-2 py-1 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400"
            >
              {t('common.retry', { defaultValue: 'Retry' })}
            </button>
          )}
        </p>
      )}
    </>
  )
}
