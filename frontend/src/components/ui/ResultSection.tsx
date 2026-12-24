// Shaped after SEED Design's result-section (@seed-design/css 3.7.1, Apache-2.0).
import type { HTMLAttributes, ReactNode } from 'react'

type Props = Omit<HTMLAttributes<HTMLDivElement>, 'title'> & {
  title: ReactNode
  description?: ReactNode
  /** The next thing to do: retry, clear the filter, make the first one */
  action?: ReactNode
  icon?: ReactNode
  tone?: 'neutral' | 'critical'
  /** large for a whole screen, medium inside a card, small for a quiet line in a drawer section (no icon) */
  size?: 'small' | 'medium' | 'large'
}

export function ResultSection({ title, description, action, icon, tone = 'neutral', size = 'medium', className = '', children, ...rest }: Props) {
  return (
    <div role={tone === 'critical' ? 'alert' : undefined} {...rest} data-size={size} className={`state ${tone === 'critical' ? 'state-error' : ''} ${className}`}>
      {icon && size !== 'small' && <span aria-hidden="true" className={`mb-1 inline-flex ${size === 'large' ? '[&>svg]:h-12 [&>svg]:w-12' : '[&>svg]:h-8 [&>svg]:w-8'}`}>{icon}</span>}
      <p className="state-title">{title}</p>
      {description && <div className="max-w-prose text-fg-neutral-muted [overflow-wrap:anywhere]">{description}</div>}
      {children}
      {action && <div className="mt-2 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  )
}
