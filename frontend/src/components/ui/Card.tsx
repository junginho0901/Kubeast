import type { ElementType, HTMLAttributes, Ref } from 'react'

const PADDING = { none: 'p-0', sm: 'p-3', md: '' } as const

type Props = HTMLAttributes<HTMLElement> & {
  as?: ElementType
  /** Takes the window's remaining height */
  fill?: boolean
  padding?: keyof typeof PADDING
  scrollX?: boolean
  /** A list card hands it to useAdaptiveTable */
  ref?: Ref<HTMLDivElement>
}

export function Card({ as: Tag = 'div', fill = false, padding = 'md', scrollX = false, className = '', ...rest }: Props) {
  return <Tag {...rest} className={['card', PADDING[padding], fill ? 'flex min-h-0 flex-1 flex-col' : '', scrollX ? 'overflow-x-auto' : '', className].filter(Boolean).join(' ')} />
}
