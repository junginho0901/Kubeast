// Shaped after SEED Design's SelectBox, Apache-2.0: a choice drawn as a box.
import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react'

// the other button attributes reach the box only when it is the button (control none)
export interface SelectBoxProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title' | 'onSelect' | 'onClick' | 'children' | 'type'> {
  /** left out with control none: a plain button, with no pressed state */
  selected?: boolean
  onSelect: () => void
  title: ReactNode
  description?: ReactNode
  media?: ReactNode
  /** none: a pressed button. radio or checkbox: the box is the label of one */
  control?: 'none' | 'radio' | 'checkbox'
  /** small (control none): a tile of a grid, its parts stacked and the media on top */
  size?: 'medium' | 'small'
  name?: string
  disabled?: boolean
  testId?: string
  className?: string
}

export function SelectBox({ selected, onSelect, title, description, media, control = 'none', size = 'medium', name, disabled, testId, className = '', ...rest }: SelectBoxProps) {
  const words = (
    <span className="min-w-0 flex-1">
      <span className="block text-sm font-medium">{title}</span>
      {description && <span className="block text-xs text-fg-neutral-muted">{description}</span>}
    </span>
  )
  if (control === 'none' && size === 'small') {
    return (
      <button {...rest} type="button" className={`tile flex min-w-0 flex-col items-stretch p-2.5 ${className}`} aria-pressed={selected} disabled={disabled} onClick={onSelect} data-testid={testId}>
        {media}
        <span className="block min-w-0">{title}</span>
        {description && <span className="block">{description}</span>}
      </button>
    )
  }
  if (control === 'none') {
    return (
      <button {...rest} type="button" className={`choice-card flex items-start gap-1.5 py-4 pr-4 pl-5 ${className}`} aria-pressed={selected} disabled={disabled} onClick={onSelect} data-testid={testId}>
        {media}
        {words}
      </button>
    )
  }
  return (
    <label className={`choice-card flex items-start gap-1.5 py-4 pr-4 pl-5 ${className}`} data-chosen={selected} aria-disabled={disabled || undefined}>
      {media}
      {words}
      <input type={control} name={name} checked={selected} disabled={disabled} onChange={onSelect} data-testid={testId} className="mt-0.5" />
    </label>
  )
}

export function SelectBoxGroup({ columns = 1, className = '', ...rest }: HTMLAttributes<HTMLDivElement> & { columns?: 1 | 2 | 3 }) {
  return <div {...rest} className={`grid gap-3 ${columns === 2 ? 'sm:grid-cols-2' : columns === 3 ? 'sm:grid-cols-3' : ''} ${className}`} />
}
