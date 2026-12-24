// An icon-only line of the folded side navigation (shape after SEED Design, Apache-2.0).
import type { ComponentProps } from 'react'
import { Link, type LinkProps } from 'react-router-dom'

const RAIL = 'sidenav-rail-item text-fg-neutral-muted'

export function RailButton({ type = 'button', ...rest }: Omit<ComponentProps<'button'>, 'className'>) {
  return <button type={type} {...rest} className={RAIL} />
}

export function RailLink(props: Omit<LinkProps, 'className'>) {
  return <Link {...props} className={RAIL} />
}
