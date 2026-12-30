// Shaped after SEED Design's list-item (@seed-design/css 3.7.1, Apache-2.0).
import type { HTMLAttributes, ReactNode } from 'react'
import { Link, type To } from 'react-router-dom'
import { swallow } from './swallow'

type Props = Omit<HTMLAttributes<HTMLElement>, 'prefix'> & {
  prefix?: ReactNode
  suffix?: ReactNode
  detail?: ReactNode
  /** Only for a row that can be chosen: aria-pressed on a button, aria-current on a link */
  selected?: boolean
  onPress?: () => void
  to?: To
  /** A link that takes the place of the current history entry */
  replace?: boolean
  disabled?: boolean
  align?: 'center' | 'top'
  /** SEED's own title, 16/22px, for a list that is what the screen is read by */
  size?: 'large'
  /** A row that is new since last looked at; the caller's words say so too */
  highlighted?: boolean
}

export function ListItem({ prefix, suffix, detail, selected, onPress, to, replace, disabled, align = 'center', size, highlighted, className = '', children, ...rest }: Props) {
  const shared = {
    ...rest,
    'data-align': align === 'top' ? 'top' : undefined,
    'data-new': highlighted || undefined,
    className: `list-row${size === 'large' ? ' list-row-large' : ''} ${className}`,
  }
  const body = (
    <>
      {prefix && <span className="inline-flex shrink-0">{prefix}</span>}
      <span className="min-w-0 flex-1">
        <span className="block">{children}</span>
        {detail && <span className="block text-[0.8125rem] leading-[1.125rem] font-normal text-fg-neutral-muted">{detail}</span>}
      </span>
      {suffix && <span className="inline-flex shrink-0 items-center gap-2">{suffix}</span>}
    </>
  )
  if (to !== undefined) {
    return <Link {...shared} to={to} replace={replace} aria-current={selected ? 'true' : rest['aria-current']} aria-disabled={disabled || undefined} onClick={disabled ? swallow : rest.onClick}>{body}</Link>
  }
  if (onPress) {
    return <button {...shared} type="button" aria-pressed={selected} disabled={disabled} onClick={onPress}>{body}</button>
  }
  return <div {...shared} aria-current={selected ? 'true' : rest['aria-current']} aria-disabled={disabled || undefined}>{body}</div>
}
