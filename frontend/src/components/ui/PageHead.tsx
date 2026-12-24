import type { HTMLAttributes, ReactNode } from 'react'

type Props = Omit<HTMLAttributes<HTMLDivElement>, 'title'> & {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  badge?: ReactNode
}

export function PageHead({ title, description, actions, badge, className = '', ...rest }: Props) {
  return (
    <div {...rest} className={`page-head ${className}`}>
      <div>
        {badge ? (
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-screen-title text-fg-neutral">{title}</h1>
            {badge}
          </div>
        ) : (
          <h1 className="text-screen-title text-fg-neutral">{title}</h1>
        )}
        {description && <p className="mt-1 text-sm text-fg-neutral-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}
