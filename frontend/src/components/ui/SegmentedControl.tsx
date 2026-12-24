// Shaped after SEED Design's segmented-control (@seed-design/css 3.7.1, Apache-2.0).
import { useId, useRef, type HTMLAttributes, type ReactNode } from 'react'
import { pressByArrow, type Activation } from './arrowKeys'
import { useSlidingIndicator } from './useSlidingIndicator'
import './pressScale'

export interface SegmentOption<T extends string = string> {
  value: T
  label: ReactNode
  icon?: ReactNode
  /** the name of a segment that shows only an icon */
  ariaLabel?: string
  /** one line about the choice: the title for the mouse, read with the group for the keyboard */
  hint?: string
  title?: string
  disabled?: boolean
  id?: string
  testId?: string
}

export type SegmentedControlProps<T extends string> = Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'aria-label'> & {
  value: T
  onValueChange: (value: T) => void
  'aria-label': string
  options: SegmentOption<T>[]
  semantics?: 'pressed' | 'radio'
  /** manual where a choice acts (a stream that starts, a read that is sent) or drops a draft */
  activation?: Activation
  disabled?: boolean
}

export function SegmentedControl<T extends string>({ value, onValueChange, options, semantics = 'pressed', activation = 'automatic', disabled, className, onKeyDown, ...rest }: SegmentedControlProps<T>) {
  const ref = useRef<HTMLDivElement>(null)
  const descId = useId()
  useSlidingIndicator(ref)
  const radio = semantics === 'radio'
  const hints = options.filter((o) => o.hint)
  // a radio group is one Tab stop: the chosen segment, or the first one that can be pressed
  const stop = options.find((o) => o.value === value && !o.disabled) ?? options.find((o) => !o.disabled)
  return (
    <div
      ref={ref}
      role={radio ? 'radiogroup' : 'group'}
      aria-describedby={hints.length ? descId : undefined}
      {...rest}
      onKeyDown={(e) => {
        onKeyDown?.(e)
        pressByArrow(e, ':scope > button', radio, activation)
      }}
      className={['seg', className].filter(Boolean).join(' ')}
    >
      {hints.length > 0 && <span id={descId} className="sr-only">{hints.map((o) => `${String(o.label)}: ${o.hint}`).join('. ')}</span>}
      {options.map((o) => (
        <button
          key={o.value}
          id={o.id}
          type="button"
          role={radio ? 'radio' : undefined}
          aria-checked={radio ? o.value === value : undefined}
          aria-pressed={radio ? undefined : o.value === value}
          tabIndex={radio && o !== stop ? -1 : undefined}
          aria-label={o.ariaLabel}
          title={o.title ?? o.hint}
          disabled={disabled || o.disabled}
          onClick={() => onValueChange(o.value)}
          data-testid={o.testId}
        >
          <span className="seg-content">{o.icon}{o.label}</span>
        </button>
      ))}
      <span className="seg-indicator" data-indicator-mark aria-hidden="true" />
    </div>
  )
}
