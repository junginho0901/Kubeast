// Shaped after SEED Design's Field (header, control, footer), Apache-2.0.
import { useId, type FieldsetHTMLAttributes, type LabelHTMLAttributes, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { CircleAlert } from '@/components/ui/icons'

export interface FieldIds {
  id: string
  'aria-describedby'?: string
  'aria-invalid'?: true
  'aria-required'?: true
}

interface FieldText {
  label: ReactNode
  /** help under the control; it stays over an error, since it often holds the rule to fix it by */
  hint?: ReactNode
  problem?: string
  /** the error is read out as it appears (role=alert); a new `problemKey` draws it anew, so it is read again */
  announce?: boolean
  problemKey?: number | string
  problemTestId?: string
  required?: boolean
  optional?: boolean
  /** characters typed and the limit, shown as n/max */
  count?: { value: number; max: number }
  className?: string
}

/** The label alone, for a form that lays its own control and words out. */
export function FieldLabel({ className = '', ...label }: LabelHTMLAttributes<HTMLLabelElement>) {
  return <label {...label} className={`field-label ${className}`.trim()} />
}

function Mark({ required, optional }: { required?: boolean; optional?: boolean }) {
  const { t } = useTranslation()
  if (required) return <span aria-hidden className="text-sm font-bold text-fg-critical" data-testid="field-required">*</span>
  if (optional) return <span className="text-xs font-normal text-fg-neutral-muted">{t('ui.optional')}</span>
  return null
}

function Footer({ id, hint, problem, count, announce, problemKey, problemTestId = 'field-problem' }: { id: string } & Pick<FieldText, 'hint' | 'problem' | 'count' | 'announce' | 'problemKey' | 'problemTestId'>) {
  if (!hint && !problem && !count) return null
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        {hint && <p id={`${id}-hint`} className="text-xs text-fg-neutral-muted">{hint}</p>}
        {problem && (
          <div className="flex min-w-0 items-start gap-1 [overflow-wrap:anywhere]">
            <CircleAlert aria-hidden className="h-4 w-4 shrink-0 text-fg-critical" />
            <p key={problemKey} id={`${id}-problem`} role={announce ? 'alert' : undefined} className="text-xs text-fg-critical" data-testid={problemTestId}>{problem}</p>
          </div>
        )}
      </div>
      {count && <span className={`shrink-0 text-xs tabular-nums ${count.value > count.max ? 'text-fg-critical' : 'text-fg-neutral-muted'}`} data-testid="field-count">{count.value}/{count.max}</span>}
    </div>
  )
}

const describe = (id: string, hint: ReactNode, problem?: string) => [hint && `${id}-hint`, problem && `${id}-problem`].filter(Boolean).join(' ') || undefined

export function Field({ label, hint, problem, announce, problemKey, problemTestId, required, optional, count, children, className = '' }: FieldText & { children: (ids: FieldIds) => ReactNode }) {
  const id = useId()
  return (
    <div className={`flex min-w-0 flex-col gap-1.5 ${className}`}>
      <div className="flex items-baseline gap-1">
        <label htmlFor={id} className="field-label mb-0">{label}</label>
        <Mark required={required} optional={optional} />
      </div>
      {children({ id, 'aria-describedby': describe(id, hint, problem), ...(problem ? { 'aria-invalid': true as const } : {}), ...(required ? { 'aria-required': true as const } : {}) })}
      <Footer id={id} hint={hint} problem={problem} count={count} announce={announce} problemKey={problemKey} problemTestId={problemTestId} />
    </div>
  )
}

/** A group of controls under one label: checkboxes, radios, a few fields that belong together. */
export function Fieldset({ label, hint, problem, announce, problemKey, problemTestId, required, optional, count, children, className = '', ...rest }: FieldText & Omit<FieldsetHTMLAttributes<HTMLFieldSetElement>, 'children' | 'className'> & { children: ReactNode }) {
  const id = useId()
  return (
    <fieldset {...rest} aria-describedby={describe(id, hint, problem)} className={`min-w-0 border-0 p-0 ${className}`}>
      <legend className="field-label">
        <span className="inline-flex items-baseline gap-1">{label}<Mark required={required} optional={optional} /></span>
      </legend>
      <div className="flex min-w-0 flex-col gap-1.5">
        {children}
        <Footer id={id} hint={hint} problem={problem} count={count} announce={announce} problemKey={problemKey} problemTestId={problemTestId} />
      </div>
    </fieldset>
  )
}
