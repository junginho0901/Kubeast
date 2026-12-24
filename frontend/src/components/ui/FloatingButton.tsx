// Shaped after SEED Design's floating-action-button and contextual-floating-button (@seed-design/css 3.7.1, Apache-2.0).
import type { ComponentProps, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown } from '@/components/ui/icons'
import { BusyContent } from './busy'
import { swallow } from './swallow'
import './pressScale'

// brand: the screen's one floating action; layer and solid: a control floating near the content it acts on
const TONE = { brand: 'floating-button-brand', layer: 'floating-button-layer', solid: 'floating-button-solid' } as const

type Named = { label: ReactNode; 'aria-label'?: string } | { label?: never; 'aria-label': string }
export type FloatingButtonProps = Omit<ComponentProps<'button'>, 'children' | 'aria-label'> & Named & {
  icon: ReactNode
  tone?: keyof typeof TONE
  loading?: boolean
}

export function FloatingButton({ icon, label, tone = 'layer', loading, className, onClick, type = 'button', ...rest }: FloatingButtonProps) {
  const words = <>{icon}{label}</>
  return (
    <button
      type={type}
      {...rest}
      aria-busy={loading || undefined}
      onClick={loading ? swallow : onClick}
      className={['floating-button', TONE[tone], label !== undefined && 'floating-button-extended', className].filter(Boolean).join(' ')}
    >
      {loading ? <BusyContent>{words}</BusyContent> : words}
    </button>
  )
}

// The "jump to latest" control of a chat list that stopped following because the reader scrolled up.
export function JumpToLatest({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation()
  const label = t('aiChat.jumpToLatest', { defaultValue: 'Jump to latest' })
  return (
    <FloatingButton
      onClick={onClick}
      aria-label={label}
      title={label}
      data-testid="jump-to-latest"
      className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 starting:opacity-0"
      icon={<ArrowDown className="h-4 w-4" />}
    />
  )
}
