import type { HTMLAttributes, ReactNode, Ref } from 'react'

const PADDING = { none: '', sm: 'p-3', md: 'p-4' } as const

type Props = Omit<HTMLAttributes<HTMLDivElement>, 'title'> & {
  padding?: keyof typeof PADDING
  title?: ReactNode
  ref?: Ref<HTMLDivElement>
}

export function Box({ padding = 'md', title, className = '', children, ...rest }: Props) {
  return (
    <div {...rest} className={['box', PADDING[padding], className].filter(Boolean).join(' ')}>
      {title && <div className="mb-2 text-sm font-bold text-fg-neutral">{title}</div>}
      {children}
    </div>
  )
}
