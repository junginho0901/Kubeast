// Shaped after SEED Design's InputButton, Apache-2.0: a field that opens a picker.
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, X } from '@/components/ui/icons'
import { FIELD_SIZE, type FieldSize } from './fieldSize'

export interface FieldButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'value'> {
  value?: ReactNode
  placeholder?: ReactNode
  open?: boolean
  size?: FieldSize
  invalid?: boolean
  readOnly?: boolean
  icon?: ReactNode
  onClear?: () => void
  ref?: Ref<HTMLButtonElement>
}

export function FieldButton({ value, placeholder, open = false, size = 'medium', invalid, readOnly, icon, onClear, className = '', onClick, ...button }: FieldButtonProps) {
  const { t } = useTranslation()
  const empty = value === undefined || value === null || value === ''
  const clearable = !!onClear && !empty && !button.disabled && !readOnly
  const trigger = (
    <button
      type="button"
      {...button}
      onClick={readOnly ? undefined : onClick}
      aria-expanded={open}
      aria-invalid={invalid || button['aria-invalid'] || undefined}
      data-readonly={readOnly || undefined}
      className={`field ${FIELD_SIZE[size]} flex ${!onClear && /(^|\s)w-/.test(className) ? '' : 'w-full'} min-w-0 items-center justify-between gap-2 ${clearable ? 'pr-16' : ''} ${onClear ? '' : className}`}
    >
      <span className="flex min-w-0 items-center gap-2">
        {icon}
        <span className={`truncate ${empty ? 'text-fg-placeholder' : 'font-medium'}`}>{empty ? placeholder : value}</span>
      </span>
      <ChevronDown aria-hidden className={`h-4 w-4 shrink-0 text-fg-neutral-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
    </button>
  )
  if (!onClear) return trigger
  return (
    <div className={`relative ${className}`}>
      {trigger}
      {clearable && (
        <button type="button" className="btn-icon btn-small absolute top-1/2 right-8 -translate-y-1/2" aria-label={t('ui.clear')} onClick={onClear}>
          <X aria-hidden className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  )
}
