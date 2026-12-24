// A button or a link that reads as a text link.
import type { ComponentProps, MouseEvent } from 'react'
import { Link, type To } from 'react-router-dom'
import { BusyContent } from './busy'
import { swallow } from './swallow'

const TONE = { accent: '', neutral: 'link-button-neutral', critical: 'link-button-critical' } as const
const SIZE = { xs: 'text-xs', sm: 'text-sm', inherit: '' } as const

interface LinkLook {
  tone?: keyof typeof TONE
  size?: keyof typeof SIZE
  loading?: boolean
}

type AsButton = ComponentProps<'button'> & { to?: never; href?: never; pressed?: boolean }
type AsLink = Omit<ComponentProps<'a'>, 'href'> & { disabled?: boolean; pressed?: never } & ({ to: To; href?: never } | { href: string; to?: never })
export type LinkButtonProps = LinkLook & (AsButton | AsLink)

export function LinkButton(props: LinkButtonProps) {
  const { tone = 'accent', size = 'inherit', loading, className, children } = props
  const classes = ['link-button', TONE[tone], SIZE[size], className].filter(Boolean).join(' ')
  const words = loading ? <BusyContent>{children}</BusyContent> : children

  if (props.to === undefined && props.href === undefined) {
    const { tone: _t, size: _s, loading: _l, className: _c, children: _ch, pressed, onClick, type = 'button', ...rest } = props as LinkLook & AsButton
    return (
      <button type={type} aria-pressed={pressed} {...rest} aria-busy={loading || undefined} onClick={loading ? swallow : onClick} className={classes}>
        {words}
      </button>
    )
  }
  const { tone: _t, size: _s, loading: _l, className: _c, children: _ch, disabled, onClick, to, href, ...rest } = props as LinkLook & AsLink
  const link = {
    ...rest,
    'aria-disabled': disabled || undefined,
    'aria-busy': loading || undefined,
    onClick: disabled || loading ? (e: MouseEvent<HTMLAnchorElement>) => swallow(e) : onClick,
    className: classes,
  }
  return to !== undefined ? <Link to={to} {...link}>{words}</Link> : <a href={href} {...link}>{words}</a>
}
