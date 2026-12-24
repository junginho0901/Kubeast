import { useTranslation } from 'react-i18next'
import { parseTypedTime } from '@/utils/time'

// A date (or a date and a minute) typed as YYYY-MM-DD[ HH:mm] — the form the
// times on screen use, in every language. A browser date field shows the
// browser's locale format instead (MDN), whatever the page language is.

interface Props {
  value: string
  onChange: (text: string) => void
  withTime?: boolean
  testId?: string
  className?: string
  id?: string
  ariaLabel?: string
  ariaDescribedBy?: string
  /** an error the caller found, beside the format check */
  ariaInvalid?: boolean
  /** whether a text names a time, for a caller that reads it in another zone than the viewer's */
  check?: (text: string) => boolean
}

export function DateTextInput({ value, onChange, withTime = false, testId, className = 'h-9', id, ariaLabel, ariaDescribedBy, ariaInvalid, check }: Props) {
  const { t } = useTranslation()
  const format = withTime ? 'YYYY-MM-DD HH:mm' : 'YYYY-MM-DD'
  const invalid = value.trim() !== '' && !(check ? check(value) : parseTypedTime(value, withTime))
  return (
    <>
      <input
        type="text"
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={format}
        id={id}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        aria-invalid={invalid || ariaInvalid || undefined}
        data-testid={testId}
        className={`mt-1 block ${withTime ? 'w-44' : 'w-32'} ${className} field px-2 font-mono ${invalid ? 'border-red-500!' : ''}`}
      />
      {invalid && (
        <span className="mt-1 block text-[11px] font-normal text-red-300">
          {t('common.dateFormatHint', { format, defaultValue: 'Enter it as {{format}}.' })}
        </span>
      )}
    </>
  )
}
