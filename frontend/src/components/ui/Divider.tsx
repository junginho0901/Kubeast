// Shaped after SEED Design's divider (@seed-design/css 3.7.1, Apache-2.0).
import type { HTMLAttributes } from 'react'

type Props = HTMLAttributes<HTMLHRElement> & {
  /** muted parts sections, subtle parts repeated items */
  tone?: 'muted' | 'subtle'
  orientation?: 'horizontal' | 'vertical'
  inset?: boolean
}

export function Divider({ tone = 'muted', orientation = 'horizontal', inset = false, className = '', ...rest }: Props) {
  return (
    <hr
      {...rest}
      aria-orientation={orientation === 'vertical' ? 'vertical' : undefined}
      className={['divider', tone === 'subtle' ? 'divider-subtle' : '', orientation === 'vertical' ? 'divider-v' : '', inset ? (orientation === 'vertical' ? 'my-2' : 'mx-4') : '', className].filter(Boolean).join(' ')}
    />
  )
}
