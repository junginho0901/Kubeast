import type { HTMLAttributes, ReactNode } from 'react'

type Props = Omit<HTMLAttributes<HTMLDivElement>, 'title'> & {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  as?: 'h2' | 'h3' | 'h4'
}

export function SectionHead({ title, description, actions, as: Tag = 'h2', className = '', ...rest }: Props) {
  return (
    <div {...rest} className={`section-head ${className}`}>
      <div className="min-w-0">
        <Tag className="text-lg font-bold text-fg-neutral">{title}</Tag>
        {description && <p className="mt-0.5 text-sm text-fg-neutral-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}
