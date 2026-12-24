// Shaped after SEED Design's QuantityPicker, Apache-2.0: − value +, and the value can be typed.
import type { InputHTMLAttributes, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Minus, Plus } from '@/components/ui/icons'
import { FIELD_SIZE, type FieldSize } from './fieldSize'
import { stepped } from './inputText'

export interface QuantityPickerProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'size' | 'min' | 'max' | 'step' | 'type'> {
  /** the text of the box: whatever is typed, so the form says what is wrong with it */
  value: string
  onChange: (value: string) => void
  min?: number
  max?: number
  step?: number
  size?: FieldSize
  invalid?: boolean
}

export function QuantityPicker({ value, onChange, min = 0, max, step = 1, size = 'medium', invalid, className = '', onKeyDown, ...input }: QuantityPickerProps) {
  const { t } = useTranslation()
  const now = value.trim() === '' ? NaN : Number(value)
  const off = input.disabled || input.readOnly
  const move = (by: number) => onChange(stepped(value, by, min, max))
  // at an end the button stays focusable: a disabled one would drop the focus it holds
  const atMin = now <= min
  const atMax = max !== undefined && now >= max
  const keyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (!off && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      move(e.key === 'ArrowUp' ? step : -step)
    }
    onKeyDown?.(e)
  }
  return (
    <div className={`field field-box ${FIELD_SIZE[size]} w-36 px-1! ${className}`} data-disabled={input.disabled || undefined} data-readonly={input.readOnly || undefined}>
      <button type="button" className="btn-icon btn-small aria-disabled:opacity-50" aria-label={t('ui.decrease')} disabled={off} aria-disabled={atMin || undefined} onClick={() => { if (!atMin) move(-step) }}>
        <Minus aria-hidden className="h-3.5 w-3.5" />
      </button>
      <input {...input} type="text" inputMode="numeric" value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={keyDown} aria-invalid={invalid || input['aria-invalid'] || undefined} className="field-input text-center tabular-nums" />
      <button type="button" className="btn-icon btn-small aria-disabled:opacity-50" aria-label={t('ui.increase')} disabled={off} aria-disabled={atMax || undefined} onClick={() => { if (!atMax) move(step) }}>
        <Plus aria-hidden className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}
