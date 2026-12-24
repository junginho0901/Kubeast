// Shaped after SEED Design's switch and switchmark (@seed-design/css 3.7.1, Apache-2.0).
import { useId, type ComponentProps, type ReactNode } from 'react'
import { swallow } from './swallow'
import { ProgressCircle } from './ProgressCircle'
import './pressScale'

const SIZE = { small: 'switch switch-small', medium: 'switch' } as const

type Named = { label: ReactNode; 'aria-label'?: string } | { label?: never; 'aria-label': string }
export type SwitchProps = Omit<ComponentProps<'button'>, 'onChange' | 'children' | 'aria-label'> & Named & {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  /** one line under a labelled switch */
  hint?: ReactNode
  size?: keyof typeof SIZE
  loading?: boolean
}

export function Switch({ checked, onCheckedChange, label, hint, size = 'medium', loading, className, onClick, ...rest }: SwitchProps) {
  const hintId = useId()
  const thumb = <span>{loading && <ProgressCircle size={14} />}</span>
  const labelled = label !== undefined
  const button = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-describedby={hint ? hintId : undefined}
      {...rest}
      aria-busy={loading || undefined}
      onClick={loading ? swallow : (e) => {
        onClick?.(e)
        onCheckedChange(!checked)
      }}
      className={labelled
        ? `switch-field inline-flex min-h-6 items-center gap-2 text-left ${size === 'small' ? 'text-xs' : 'text-sm'} text-fg-neutral focus-visible:outline-2 focus-visible:outline-offset-2`
        : [SIZE[size], className].filter(Boolean).join(' ')}
    >
      {labelled ? <><span className={SIZE[size]}>{thumb}</span><span className="switch-label">{label}</span></> : thumb}
    </button>
  )
  if (!labelled) return button
  return (
    <div className={['flex min-w-0 flex-col gap-0.5', className].filter(Boolean).join(' ')}>
      {button}
      {hint && <p id={hintId} className="switch-hint text-xs text-fg-neutral-muted">{hint}</p>}
    </div>
  )
}
