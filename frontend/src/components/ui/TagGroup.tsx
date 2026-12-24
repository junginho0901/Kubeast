// Shaped after SEED Design's tag-group (@seed-design/css 3.7.1, Apache-2.0).
import { type HTMLAttributes, type ReactNode } from 'react'

const SIZES = { t2: 'text-xs', t3: 'text-[0.8125rem]', t4: 'text-sm' } as const
const TONES = { neutralSubtle: 'text-fg-neutral-subtle', neutral: 'text-fg-neutral-muted', brand: 'text-fg-brand' } as const

export interface Tag {
  label: ReactNode
  icon?: ReactNode
  tone?: keyof typeof TONES
  strong?: boolean
  /** Gives way first when the line is short, with an ellipsis */
  truncate?: boolean
  key?: string
}

type Props = HTMLAttributes<HTMLSpanElement> & {
  /** Empty entries (false, null) are left out, separator and all */
  items: (Tag | false | null | undefined)[]
  size?: keyof typeof SIZES
  separator?: string
}

export function TagGroup({ items, size = 't3', separator = '·', className = '', ...rest }: Props) {
  const tags = items.filter((item): item is Tag => Boolean(item))
  return (
    <span {...rest} className={`tag-group ${SIZES[size]} ${className}`}>
      {tags.map((tag, i) => (
        <span key={tag.key ?? i} className={`relative inline-flex max-w-full ${tag.truncate ? 'min-w-0' : ''}`}>
          {i > 0 && <span aria-hidden="true" className="tag-separator text-fg-neutral-subtle">{separator}</span>}
          <span className={`inline-flex items-center gap-1 ${TONES[tag.tone ?? 'neutral']} ${tag.strong ? 'font-bold' : ''} ${tag.truncate ? 'min-w-0' : 'break-all'}`}>
            {tag.icon && <span aria-hidden="true" className="inline-flex shrink-0 [&>svg]:h-3.5 [&>svg]:w-3.5">{tag.icon}</span>}
            {tag.truncate ? <span className="truncate">{tag.label}</span> : tag.label}
          </span>
        </span>
      ))}
    </span>
  )
}
