import { useId, type ReactNode } from 'react'

import CustomDropdown, { type DropdownOption } from '@/components/CustomDropdown'
import type { FieldIds } from './fields'

// The editor's choosing parts, which take the place of the browser's select, checkbox and radio: a dropdown in the
// console's own style, a switch that is pressed on or off, and a row of buttons of which one is pressed. Each says
// what it is to a screen reader (its field's label, role=switch, aria-pressed) and takes the keyboard as a button does.

export interface Choice {
  value: string
  label: string
  // one line after the label in the open list ("what this choice does")
  hint?: string
  // a CSS colour drawn as a small swatch before the label (a colour choice)
  swatch?: string
  disabled?: boolean
  testId?: string
}

/** A choice of a few, as a dropdown: the form's `Field` names it and describes it through `ids`. */
export function FieldSelect({ ids, value, onChange, options, disabled, testId, placeholder, ariaLabel }: { ids?: Partial<FieldIds>; value: string; onChange: (value: string) => void; options: Choice[]; disabled?: boolean; testId?: string; placeholder?: string; ariaLabel?: string }) {
  const list: DropdownOption[] = options.map((o) => ({ value: o.value, label: o.label, listHint: o.hint, swatch: o.swatch, disabled: o.disabled, testId: o.testId }))
  return (
    <CustomDropdown
      size="sm"
      options={list}
      value={value}
      onChange={onChange}
      disabled={disabled}
      testId={testId}
      placeholder={placeholder}
      id={ids?.id}
      ariaLabel={ids?.id ? undefined : ariaLabel}
      ariaDescribedBy={ids?.['aria-describedby']}
      ariaInvalid={ids?.['aria-invalid']}
    />
  )
}

/** A yes-or-no choice: a switch with its words, pressed on or off. */
export function Toggle({ on, onChange, children, hint, disabled, testId }: { on: boolean; onChange: (on: boolean) => void; children: ReactNode; hint?: ReactNode; disabled?: boolean; testId?: string }) {
  const hintId = useId()
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-describedby={hint ? hintId : undefined}
        disabled={disabled}
        onClick={() => onChange(!on)}
        className="inline-flex min-h-6 items-center gap-2 rounded-sm text-left text-xs text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400 disabled:opacity-60"
        data-testid={testId}
      >
        <span className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-control px-0.5 transition-colors motion-reduce:transition-none ${on ? 'bg-primary-600' : 'bg-slate-700'}`}>
          <span className={`h-3.5 w-3.5 rounded-full bg-white transition-transform motion-reduce:transition-none ${on ? 'translate-x-4' : ''}`} />
        </span>
        <span>{children}</span>
      </button>
      {hint && <p id={hintId} className="pl-11 text-xs text-slate-400">{hint}</p>}
    </div>
  )
}

/** One of a few choices as buttons side by side, the chosen one pressed. */
export function Segmented({ value, onChange, options, label, disabled, testId }: { value: string; onChange: (value: string) => void; options: Choice[]; label: string; disabled?: boolean; testId?: string }) {
  const descId = useId()
  // each choice's one-line description is on the button's title for the mouse and read out for the keyboard with the group
  const described = options.some((o) => o.hint)
  return (
    <div role="group" aria-label={label} aria-describedby={described ? descId : undefined} className="inline-flex flex-wrap overflow-hidden rounded-lg border border-control bg-slate-700" data-testid={testId}>
      {described && <span id={descId} className="sr-only">{options.filter((o) => o.hint).map((o) => `${o.label}: ${o.hint}`).join('. ')}</span>}
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          disabled={disabled || o.disabled}
          title={o.hint}
          onClick={() => onChange(o.value)}
          className="min-h-7.5 px-3 text-xs font-medium text-slate-400 transition-colors hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-400 disabled:opacity-50 aria-pressed:bg-slate-600 aria-pressed:text-ink aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-primary-400 motion-reduce:transition-none"
          data-testid={o.testId}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
