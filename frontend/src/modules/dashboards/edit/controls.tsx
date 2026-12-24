import type { ReactNode } from 'react'

import Select, { type SelectOption, type SelectProps } from '@/components/ui/Select'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { Switch } from '@/components/ui/Switch'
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
export function FieldSelect({ ids, value, onChange, options, disabled, testId, placeholder, ariaLabel, size = 'medium' }: { ids?: Partial<FieldIds>; value: string; onChange: (value: string) => void; options: Choice[]; disabled?: boolean; testId?: string; placeholder?: string; ariaLabel?: string; size?: SelectProps['size'] }) {
  const list: SelectOption[] = options.map((o) => ({ value: o.value, label: o.label, listHint: o.hint, swatch: o.swatch, disabled: o.disabled, testId: o.testId }))
  return (
    <Select
      size={size}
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
  return <Switch checked={on} onCheckedChange={onChange} label={children} hint={hint} disabled={disabled} data-testid={testId} />
}

/** One of a few choices as buttons side by side, the chosen one pressed. */
export function Segmented({ value, onChange, options, label, disabled, testId }: { value: string; onChange: (value: string) => void; options: Choice[]; label: string; disabled?: boolean; testId?: string }) {
  return <SegmentedControl value={value} onValueChange={onChange} options={options} aria-label={label} disabled={disabled} data-testid={testId} className="w-fit max-w-full shrink-0" />
}
