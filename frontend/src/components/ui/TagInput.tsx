// Shaped after SEED Design's TagGroup in a field, Apache-2.0.
import { useState, type InputHTMLAttributes, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from '@/components/ui/icons'
import { isImeKey } from '@/utils/ime'
import { addTags } from './inputText'

export interface TagInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'size' | 'type'> {
  values: readonly string[]
  onChange: (values: string[]) => void
  max?: number
  invalid?: boolean
  /** the name of a tag's remove button, when the shared words do not say enough */
  removeLabel?: (tag: string) => string
}

export function TagInput({ values, onChange, max, invalid, removeLabel, className = '', onKeyDown, onBlur, ...input }: TagInputProps) {
  const { t } = useTranslation()
  const [text, setText] = useState('')
  const off = input.disabled || input.readOnly
  const add = () => {
    if (!text.trim()) return
    onChange(addTags(values, text, max))
    setText('')
  }
  const keyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (!isImeKey(e)) {
      if ((e.key === 'Enter' || e.key === ',') && (text.trim() || e.key === ',')) {
        e.preventDefault()
        add()
        return
      }
      if (e.key === 'Backspace' && !text && values.length && !off) onChange(values.slice(0, -1))
    }
    onKeyDown?.(e)
  }
  return (
    <div className={`field field-box flex-wrap min-h-10 px-2 py-1 text-sm ${className}`} data-disabled={input.disabled || undefined} data-readonly={input.readOnly || undefined}>
      {values.map((tag) => (
        <span key={tag} className="value-chip gap-1">
          {tag}
          {!off && (
            <button type="button" className="tag-remove" aria-label={removeLabel ? removeLabel(tag) : t('ui.removeItem', { item: tag })} onClick={() => onChange(values.filter((x) => x !== tag))}>
              <X aria-hidden className="h-3 w-3" />
            </button>
          )}
        </span>
      ))}
      <input {...input} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={keyDown} onBlur={(e) => { add(); onBlur?.(e) }} aria-invalid={invalid || input['aria-invalid'] || undefined} className="field-input min-w-24" />
    </div>
  )
}
