// Shaped after SEED Design's reaction-button (@seed-design/css 3.7.1, Apache-2.0).
import type { ComponentProps, ReactNode } from 'react'
import { BusyContent } from './busy'
import { swallow } from './swallow'
import './pressScale'

const TONE = { brand: 'reaction-brand', positive: 'reaction-positive', critical: 'reaction-critical' } as const

export type ReactionButtonProps = Omit<ComponentProps<'button'>, 'children'> & {
  pressed: boolean
  icon: ReactNode
  /** words beside the icon; without them give an aria-label */
  children?: ReactNode
  count?: number
  tone?: keyof typeof TONE
  size?: 'xsmall' | 'small'
  loading?: boolean
}

export function ReactionButton({ pressed, icon, children, count, tone = 'brand', size = 'xsmall', loading, className, onClick, type = 'button', ...rest }: ReactionButtonProps) {
  const words = <>{icon}{children}{count !== undefined && <span className="reaction-count">{count}</span>}</>
  return (
    <button
      type={type}
      aria-pressed={pressed}
      {...rest}
      aria-busy={loading || undefined}
      onClick={loading ? swallow : onClick}
      className={['btn-row reaction-button', TONE[tone], size === 'small' && 'reaction-small h-9 text-sm', className].filter(Boolean).join(' ')}
    >
      {loading ? <BusyContent>{words}</BusyContent> : words}
    </button>
  )
}
