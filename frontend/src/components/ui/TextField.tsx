// Shaped after SEED Design's TextField, Apache-2.0.
import { useRef, type InputHTMLAttributes, type ReactNode, type Ref, type TextareaHTMLAttributes } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from '@/components/ui/icons'
import { FIELD_SIZE, type FieldSize } from './fieldSize'

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size' | 'prefix'> {
  size?: FieldSize
  invalid?: boolean
  mono?: boolean
  prefix?: ReactNode
  suffix?: ReactNode
  /** draws a clear button while there is a value */
  onClear?: () => void
  ref?: Ref<HTMLInputElement>
}

export function TextField({ size = 'medium', invalid, mono, prefix, suffix, onClear, className = '', type = 'text', ref, ...input }: TextFieldProps) {
  const { t } = useTranslation()
  const own = useRef<HTMLInputElement | null>(null)
  const setRef = (el: HTMLInputElement | null) => {
    own.current = el
    if (typeof ref === 'function') ref(el)
    else if (ref) ref.current = el
  }
  const bad = invalid || input['aria-invalid'] || undefined
  const font = mono ? 'font-mono' : ''
  // the shape follows the props, not the value, so typing never remounts the input
  if (!prefix && !suffix && !onClear) {
    return <input {...input} ref={ref} type={type} aria-invalid={bad} className={`field ${FIELD_SIZE[size]} ${font} ${className}`} />
  }
  return (
    <div className={`field field-box ${FIELD_SIZE[size]} ${className}`} data-disabled={input.disabled || undefined} data-readonly={input.readOnly || undefined}>
      {prefix && <span className="field-affix">{prefix}</span>}
      <input {...input} ref={setRef} type={type} aria-invalid={bad} className={`field-input ${font}`} />
      {onClear && !!input.value && !input.disabled && !input.readOnly && (
        <button type="button" className="btn-icon btn-small" aria-label={t('ui.clear')} onClick={() => { onClear(); own.current?.focus() }}>
          <X aria-hidden className="h-3.5 w-3.5" />
        </button>
      )}
      {suffix && <span className="field-affix">{suffix}</span>}
    </div>
  )
}

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  size?: FieldSize
  invalid?: boolean
  mono?: boolean
  ref?: Ref<HTMLTextAreaElement>
}

export function Textarea({ size = 'medium', invalid, mono, rows = 3, className = '', ...area }: TextareaProps) {
  return <textarea {...area} rows={rows} aria-invalid={invalid || area['aria-invalid'] || undefined} className={`field ${size === 'large' ? 'px-4 text-base rounded-r3' : 'px-3.5 text-sm'} ${mono ? 'font-mono' : ''} ${className}`} />
}
