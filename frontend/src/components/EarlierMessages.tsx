import { useTranslation } from 'react-i18next'
import { ActionButton } from '@/components/ui/ActionButton'

// The top of a chat list while the conversation has messages the screen does not hold (AI Chat, the floating chat):
// how many, and the button that reads the page before them.
export default function EarlierMessages({ hidden, loading, error, onLoad }: { hidden: number; loading: boolean; error?: string | null; onLoad: () => void }) {
  const { t } = useTranslation()
  if (hidden <= 0) return null
  return (
    <div className="flex flex-wrap items-center justify-center gap-3 px-4 py-3 text-xs text-fg-neutral-muted" data-testid="chat-earlier">
      <span data-testid="chat-earlier-count">{t('aiChat.earlier.hidden', { defaultValue: 'Earlier messages not shown: {{count}}', count: hidden })}</span>
      <ActionButton size="xsmall" onClick={onLoad} disabled={loading} loading={loading} data-testid="chat-earlier-load">
        {t('aiChat.earlier.load', { defaultValue: 'Load earlier messages' })}
      </ActionButton>
      {error && <span className="text-fg-critical" data-testid="chat-earlier-error">{t('aiChat.earlier.error', { defaultValue: 'Could not load the earlier messages: {{error}}', error })}</span>}
    </div>
  )
}
