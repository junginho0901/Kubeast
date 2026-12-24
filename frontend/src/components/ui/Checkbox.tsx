// Shaped after SEED Design's Checkbox, Apache-2.0. The browser's box, drawn by ui-theme.css.
import { useCallback, type InputHTMLAttributes, type ReactNode } from 'react'

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'size' | 'onChange' | 'checked'> {
  checked: boolean
  indeterminate?: boolean
  onCheckedChange?: (checked: boolean) => void
  /** words beside the box, pressed with it; without them give aria-label */
  label?: ReactNode
  size?: 'medium' | 'large'
}

export function Checkbox({ checked, indeterminate = false, onCheckedChange, label, size = 'medium', className = '', ...input }: CheckboxProps) {
  const mixed = useCallback((el: HTMLInputElement | null) => { if (el) el.indeterminate = indeterminate }, [indeterminate])
  const box = (
    <input
      {...input}
      ref={mixed}
      type="checkbox"
      checked={checked}
      onChange={(e) => onCheckedChange?.(e.target.checked)}
      data-size={size}
      className={label ? undefined : className || undefined}
    />
  )
  if (!label) return box
  return (
    <label className={`check-label ${size === 'large' ? 'text-base' : 'text-sm'} ${className}`}>
      {box}
      <span className="min-w-0 flex-1">{label}</span>
    </label>
  )
}
