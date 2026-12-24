// Shaped after SEED Design's accordion (@seed-design/css 3.7.1, Apache-2.0).
import { useState, type DetailsHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react'
import { ChevronDown } from '@/components/ui/icons'

type Props = Omit<DetailsHTMLAttributes<HTMLDetailsElement>, 'title' | 'prefix' | 'open' | 'onToggle'> & {
  title: ReactNode
  description?: ReactNode
  prefix?: ReactNode
  /** Between the title and the chevron: a count or a badge (nothing pressable) */
  suffix?: ReactNode
  /** With onOpenChange the parent decides; alone it is followed when it changes, and a press stands in between */
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  variant?: 'separated' | 'inline'
  disabled?: boolean
  /** For the pressable row itself (data-testid and the like) */
  summaryProps?: HTMLAttributes<HTMLElement> & { 'data-testid'?: string }
}

export function Accordion({ title, description, prefix, suffix, open, defaultOpen = false, onOpenChange, variant = 'separated', disabled, summaryProps, className = '', children, ...rest }: Props) {
  const [own, setOwn] = useState(open ?? defaultOpen)
  const [given, setGiven] = useState(!!open)
  if (given !== !!open) {
    setGiven(!!open)
    setOwn(!!open)
  }
  const isOpen = onOpenChange ? open ?? own : own
  const change = (next: boolean) => {
    setOwn(next)
    onOpenChange?.(next)
  }
  return (
    <details
      {...rest}
      open={isOpen}
      onToggle={(e) => {
        const next = e.currentTarget.open
        if (next !== isOpen) change(next)
      }}
      className={`accordion ${variant === 'inline' ? 'accordion-inline' : 'disclosure'} ${className}`}
    >
      <summary
        {...summaryProps}
        className={`list-none ${summaryProps?.className ?? ''}`.trim()}
        aria-expanded={isOpen}
        aria-disabled={disabled || undefined}
        onClick={(e) => {
          summaryProps?.onClick?.(e)
          e.preventDefault()
          if (!disabled) change(!isOpen)
        }}
      >
        {prefix && <span aria-hidden="true" className="inline-flex shrink-0">{prefix}</span>}
        <span className="min-w-0 flex-1">
          <span className="block">{title}</span>
          {description && <span className="block text-[0.8125rem] font-normal text-fg-neutral-muted">{description}</span>}
        </span>
        {suffix}
        <ChevronDown className="accordion-chevron h-4 w-4 shrink-0" />
      </summary>
      <div className="accordion-body">{children}</div>
    </details>
  )
}
