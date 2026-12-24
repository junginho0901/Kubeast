import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { parseTypedTime } from '@/utils/time'
import { dayText, timeOf } from './calendar'
import { DatePicker } from './DatePicker'
import { TimePicker } from './TimePicker'

// A date (or a date and a minute) typed as YYYY-MM-DD[ HH:mm] — the form the
// times on screen use, in every language — or picked with the buttons beside it.
// A browser date field shows the browser's locale format instead (MDN).

interface Props {
  value: string
  onChange: (text: string) => void
  withTime?: boolean
  /** 'end' for the closing field of a span: a day picked with no time yet gets 23:59, not 00:00 */
  edge?: 'start' | 'end'
  testId?: string
  className?: string
  id?: string
  ariaLabel?: string
  ariaDescribedBy?: string
  /** an error the caller found, beside the format check */
  ariaInvalid?: boolean
  /** whether a text names a time, for a caller that reads it in another zone than the viewer's */
  check?: (text: string) => boolean
  disabled?: boolean
  readOnly?: boolean
}

export function DateTextInput({ value, onChange, withTime = false, edge = 'start', testId, className = 'h-10', id, ariaLabel, ariaDescribedBy, ariaInvalid, check, disabled, readOnly }: Props) {
  const { t } = useTranslation()
  const format = withTime ? 'YYYY-MM-DD HH:mm' : 'YYYY-MM-DD'
  const invalid = value.trim() !== '' && !(check ? check(value) : parseTypedTime(value, withTime))
  const errorId = useId()
  const pickers = !disabled && !readOnly

  return (
    <>
      {/* the pickers sit inside the box, at its right end */}
      <span className="relative inline-flex w-fit max-w-full">
        <input
          type="text"
          inputMode="numeric"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={format}
          id={id}
          aria-label={ariaLabel}
          aria-describedby={[ariaDescribedBy, invalid && errorId].filter(Boolean).join(' ') || undefined}
          aria-invalid={invalid || ariaInvalid || undefined}
          data-testid={testId}
          disabled={disabled}
          readOnly={readOnly}
          className={`block ${withTime ? (pickers ? 'w-60 pr-[4.25rem]!' : 'w-44') : (pickers ? 'w-36 pr-9!' : 'w-32')} ${className} field px-2 font-mono ${invalid ? 'border-stroke-critical-solid!' : ''}`}
        />
        {pickers && (
          <span data-picker className="absolute inset-y-0 right-0.5 inline-flex items-center font-normal">
            <DatePicker
              value={value}
              edge={withTime ? edge : undefined}
              onPick={onChange}
              testId={testId ? `${testId}-calendar` : undefined}
            />
            {withTime && (
              <TimePicker
                value={timeOf(value)}
                onChange={(time) => onChange(`${parseTypedTime(value.trim().slice(0, 10)) ? value.trim().slice(0, 10) : dayText(new Date())} ${time}`)}
                testId={testId ? `${testId}-clock` : undefined}
              />
            )}
          </span>
        )}
      </span>
      {invalid && (
        <span id={errorId} data-date-error className="mt-1 block text-[11px] font-normal text-fg-critical-contrast">
          {t('common.dateFormatHint', { format, defaultValue: 'Enter it as {{format}}.' })}
        </span>
      )}
    </>
  )
}
