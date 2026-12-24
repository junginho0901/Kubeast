// Shaped after SEED Design's action-button, layout iconOnly (@seed-design/css 3.7.1, Apache-2.0).
import type { ComponentProps, ReactNode } from 'react'
import { swallow } from './swallow'
import { ProgressCircle } from './ProgressCircle'
import './pressScale'

const SIZE = { tiny: 'btn-icon btn-small', xsmall: 'btn-icon', small: 'btn-icon h-9 w-9 rounded-lg' } as const
const TONE = { ghost: '', brandSolid: 'btn-primary', criticalSolid: 'btn-danger' } as const

export type IconButtonProps = Omit<ComponentProps<'button'>, 'aria-label' | 'children'> & {
  'aria-label': string
  icon: ReactNode
  size?: keyof typeof SIZE
  variant?: keyof typeof TONE
  pressed?: boolean
  /** a 40px pointer target around a smaller button */
  hitArea?: boolean
  loading?: boolean
}

export function IconButton({ icon, size = 'xsmall', variant = 'ghost', pressed, hitArea, loading, className, onClick, type = 'button', ...rest }: IconButtonProps) {
  return (
    <button
      type={type}
      aria-pressed={pressed}
      {...rest}
      aria-busy={loading || undefined}
      onClick={loading ? swallow : onClick}
      className={[SIZE[size], TONE[variant], hitArea && 'hit-area-40', className].filter(Boolean).join(' ')}
    >
      {loading ? <ProgressCircle /> : icon}
    </button>
  )
}
