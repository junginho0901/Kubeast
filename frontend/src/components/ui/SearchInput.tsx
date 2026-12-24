// Shaped after SEED Design's SearchInput, Apache-2.0.
import { useRef, type InputHTMLAttributes, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { Search, X } from '@/components/ui/icons'
import { FIELD_SIZE, type FieldSize } from './fieldSize'

export interface SearchInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size' | 'value' | 'onChange' | 'type'> {
  value: string
  onValueChange: (value: string) => void
  'aria-label': string
  /** what the clear button does beside emptying the box */
  onClear?: () => void
  size?: FieldSize
  /** classes of the wrapper (placing, width) */
  className?: string
  ref?: Ref<HTMLInputElement>
}

export function SearchInput({ value, onValueChange, onClear, size = 'medium', className = '', ref, ...input }: SearchInputProps) {
  const { t } = useTranslation()
  const own = useRef<HTMLInputElement | null>(null)
  const setRef = (el: HTMLInputElement | null) => {
    own.current = el
    if (typeof ref === 'function') ref(el)
    else if (ref) ref.current = el
  }
  return (
    <span
      className={`field field-box search-field ${FIELD_SIZE[size]} pr-1 pl-4 rounded-r2_5 ${className}`}
      data-disabled={input.disabled || undefined}
      data-readonly={input.readOnly || undefined}
      // a press on the box itself or its mark goes to the words, as one on the input would
      onMouseDown={(e) => { if (!(e.target as Element).closest('input, button')) { e.preventDefault(); own.current?.focus() } }}
    >
      <Search aria-hidden />
      <input {...input} ref={setRef} type="search" value={value} onChange={(e) => onValueChange(e.target.value)} className="field-input" />
      {value && !input.disabled && !input.readOnly && (
        <button type="button" className="btn-icon btn-small search-clear" aria-label={t('ui.clear')} onClick={() => { onValueChange(''); onClear?.(); own.current?.focus() }}>
          <X aria-hidden className="h-3.5 w-3.5" />
        </button>
      )}
    </span>
  )
}
