// Shaped after SEED Design's notification-badge (@seed-design/css 3.7.1, Apache-2.0).
import type { HTMLAttributes } from 'react'

const TONES = { brand: 'notification-badge-brand', pending: 'bg-badge-surface-pending text-badge-text-pending' } as const

type Props = HTMLAttributes<HTMLSpanElement> & { tone?: keyof typeof TONES } & (
    | { count: number; /** What the number counts, for a screen reader */ label?: string; dot?: never }
    // a dot says nothing by itself, so it must have words
    | { dot: true; label: string; count?: never }
  )

export function NotificationBadge({ count, dot, label, tone = 'brand', className = '', ...rest }: Props) {
  if (dot) {
    return (
      <span {...rest} data-size="small" className={`inline-flex shrink-0 ${className}`}>
        <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${TONES[tone]}`} />
        <span className="sr-only">{label}</span>
      </span>
    )
  }
  if (!count || count <= 0) return null
  return (
    <span {...rest} data-size="large" className={`notification-badge ${TONES[tone]} ${className}`}>
      {count > 99 ? '99+' : count}
      {label && <span className="sr-only"> {label}</span>}
    </span>
  )
}
