import { ArrowDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'

// The "jump to latest" control of a chat list that stopped following because the reader scrolled up.
export default function JumpToLatest({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation()
  const label = t('aiChat.jumpToLatest', { defaultValue: 'Jump to latest' })
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      data-testid="jump-to-latest"
      className="btn-icon absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full border border-(--ui-stroke) bg-(--ui-floating)! shadow-lg starting:opacity-0 hit-area-40"
    >
      <ArrowDown className="h-4 w-4" />
    </button>
  )
}
