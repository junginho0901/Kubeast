// Shaped after SEED Design's RadioGroup, Apache-2.0. The browser's radios (arrow keys move the choice), drawn by ui-theme.css.
import { useId, type HTMLAttributes, type ReactNode } from 'react'

export interface RadioOption {
  value: string
  label: ReactNode
  description?: ReactNode
  disabled?: boolean
  testId?: string
}

export interface RadioGroupProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange'> {
  value: string
  onValueChange: (value: string) => void
  options: readonly RadioOption[]
  name?: string
  disabled?: boolean
  orientation?: 'vertical' | 'horizontal'
  size?: 'medium' | 'large'
  /** each option in a box, the chosen one marked */
  boxed?: boolean
}

export function RadioGroup({ value, onValueChange, options, name, disabled, orientation = 'vertical', size = 'medium', boxed, className = '', ...rest }: RadioGroupProps) {
  const id = useId()
  return (
    <div {...rest} role="radiogroup" className={`flex ${orientation === 'vertical' ? `flex-col ${boxed ? 'gap-3' : 'gap-1'}` : 'flex-wrap gap-x-4 gap-y-1'} ${className}`}>
      {options.map((o, i) => (
        <label
          key={o.value}
          className={`check-label ${boxed ? 'choice-card' : ''} ${size === 'large' ? 'text-base' : 'text-sm'}`}
          data-chosen={boxed ? o.value === value : undefined}
          aria-disabled={(boxed && (disabled || o.disabled)) || undefined}
        >
          <input
            type="radio"
            name={name ?? id}
            value={o.value}
            checked={o.value === value}
            disabled={disabled || o.disabled}
            onChange={() => onValueChange(o.value)}
            data-size={size}
            data-testid={o.testId}
            aria-describedby={o.description ? `${id}-${i}` : undefined}
          />
          <span className="min-w-0">
            {o.label}
            {o.description && <span id={`${id}-${i}`} aria-hidden className="block text-xs text-fg-neutral-muted">{o.description}</span>}
          </span>
        </label>
      ))}
    </div>
  )
}
