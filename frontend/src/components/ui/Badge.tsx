// Shaped after SEED Design's badge (@seed-design/css 3.7.1, Apache-2.0).
import type { HTMLAttributes, ReactNode } from 'react'
import { Link, type To } from 'react-router-dom'
import { BADGE_CLASS, statusTone, type Tone } from './badgeTone'

type Props = HTMLAttributes<HTMLElement> & {
  /** A badge that leads somewhere: a console address (to) or another site's (href) */
  to?: To
  href?: string
  tone?: Tone
  variant?: 'weak' | 'solid' | 'outline'
  icon?: ReactNode
  /** Cuts a long label with an ellipsis; the whole of it is the title */
  truncate?: boolean
  /** Breaks a long name onto more lines instead of running out of its box */
  wrap?: boolean
}

export function Badge({ tone = 'neutral', variant = 'weak', icon, truncate = false, wrap = false, to, href, className = '', title, children, ...rest }: Props) {
  const whole = typeof children === 'string' || typeof children === 'number' ? String(children) : undefined
  const linked = to !== undefined || href !== undefined
  const shared = {
    ...rest,
    title: title ?? (truncate ? whole : undefined),
    className: ['badge', BADGE_CLASS[tone], variant === 'weak' ? '' : `badge-${variant}`, icon ? 'gap-1' : '', truncate ? 'max-w-48' : '', wrap ? 'badge-wrap' : '', linked ? 'badge-link' : '', className].filter(Boolean).join(' '),
  }
  const body = (
    <>
      {icon && <span aria-hidden="true" className="inline-flex shrink-0 [&>svg]:h-3 [&>svg]:w-3">{icon}</span>}
      {truncate ? <span className="truncate">{children}</span> : children}
    </>
  )
  if (to !== undefined) return <Link {...shared} to={to}>{body}</Link>
  if (href !== undefined) return <a {...shared} href={href} target="_blank" rel="noreferrer">{body}</a>
  return <span {...shared}>{body}</span>
}

// tone: the kind's own colour, as its list draws it; without one the words decide.
// label: the text on screen when it differs from the value the colour is picked from.
export function StatusBadge({ status, label, tone }: { status: string; label?: string; tone?: Tone }) {
  return (
    <Badge tone={tone ?? statusTone(status)} title={label && label !== status ? status : undefined}>
      {label || status || '-'}
    </Badge>
  )
}
