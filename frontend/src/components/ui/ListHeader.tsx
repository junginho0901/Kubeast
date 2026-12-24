// Shaped after SEED Design's list-header (@seed-design/css 3.7.1, Apache-2.0).
import type { HTMLAttributes, ReactNode } from 'react'

type Props = HTMLAttributes<HTMLDivElement> & {
  variant?: 'mediumWeak' | 'boldSolid'
  as?: 'h2' | 'h3' | 'h4'
  suffix?: ReactNode
}

export function ListHeader({ variant = 'mediumWeak', as: Tag = 'h3', suffix, className = '', children, ...rest }: Props) {
  return (
    <div {...rest} className={`list-header ${variant === 'boldSolid' ? 'list-header-bold' : ''} ${className}`}>
      <Tag className="min-w-0">{children}</Tag>
      {suffix}
    </div>
  )
}
