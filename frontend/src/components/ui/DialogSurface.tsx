// The box of a window whose frame (DialogOverlay, its own role and keys) the screen draws. Shape after SEED Design's dialog, Apache-2.0.
import type { ComponentProps } from 'react'

export function DialogSurface({ className, ...rest }: ComponentProps<'div'>) {
  return <div {...rest} className={['dialog', className].filter(Boolean).join(' ')} />
}
