// Shaped after SEED Design's action-button (@seed-design/css 3.7.1, Apache-2.0).
import { Children, isValidElement, type ComponentProps, type MouseEvent, type ReactNode } from 'react'
import { Link, type To } from 'react-router-dom'
import { BusyBeside, BusyContent } from './busy'
import { swallow } from './swallow'
import './pressScale'

export type ActionVariant = 'brandSolid' | 'neutralSolid' | 'neutralWeak' | 'criticalSolid' | 'criticalWeak' | 'ghost'
export type ActionSize = 'tiny' | 'xsmall' | 'small' | 'medium' | 'large'

interface ActionLook {
  variant?: ActionVariant
  size?: ActionSize
  /** High contrast draws the accent button as a secondary one */
  hcPrimary?: boolean
  loading?: boolean
  /** The words tell the progress ("Saving…"): they stay on screen beside the circle */
  progressWords?: boolean
  prefixIcon?: ReactNode
  suffixIcon?: ReactNode
}

const TONE: Record<ActionVariant, string> = {
  brandSolid: 'btn-primary',
  neutralSolid: 'btn-neutral',
  neutralWeak: 'btn-secondary',
  criticalSolid: 'btn-danger',
  criticalWeak: 'btn-weak-danger',
  ghost: 'btn-ghost',
}

const SIZE: Record<ActionSize, string> = {
  tiny: 'btn-small btn-tiny',
  xsmall: 'btn-small',
  small: 'btn-pad-small h-9 text-sm',
  medium: 'h-10 text-sm',
  large: 'btn-large',
}

const GAP: Record<ActionSize, string> = { tiny: 'gap-1', xsmall: 'gap-1', small: 'gap-1', medium: 'gap-1.5', large: 'gap-2' }

// centred unless the caller aligns it (two justify utilities would be settled by the stylesheet's order, not the caller)
function alignOf(className = '') {
  if (/(^|\s)justify-/.test(className)) return ''
  return /(^|\s)text-left(\s|$)/.test(className) ? 'justify-start' : 'justify-center'
}

function actionClass({ variant = 'neutralWeak', size = 'medium', hcPrimary }: ActionLook, className?: string) {
  const row = !hcPrimary && (size === 'tiny' || size === 'xsmall') && (variant === 'neutralWeak' || variant === 'criticalWeak')
  const base = row
    ? [variant === 'neutralWeak' ? 'btn-row' : 'btn-row-danger', size === 'tiny' && 'px-2 py-0.5']
    : ['btn', hcPrimary ? 'btn-primary seed-secondary' : TONE[variant], SIZE[size], 'inline-flex items-center', alignOf(className), GAP[size]]
  return [...base, className].filter(Boolean).join(' ')
}

// an element with nothing inside it, as an icon is
function isIcon(node: ReactNode) {
  return isValidElement<{ children?: ReactNode }>(node) && typeof node.type !== 'string' && node.props.children === undefined
}

function content({ size, loading, progressWords, prefixIcon, suffixIcon }: ActionLook, children: ReactNode) {
  if (loading) {
    const parts = Children.toArray(children)
    const childIcon = !prefixIcon && parts.length > 1 && isIcon(parts[0])
    const words = childIcon ? parts.slice(1) : parts
    // a button with an icon swaps it for the circle and keeps its words, so it still says what it is
    if (words.length > 0 && (prefixIcon || childIcon || progressWords)) {
      return <BusyBeside size={size === 'tiny' || size === 'xsmall' ? 14 : 16}>{words}{suffixIcon}</BusyBeside>
    }
    return <BusyContent>{prefixIcon}{children}{suffixIcon}</BusyContent>
  }
  return <>{prefixIcon}{children}{suffixIcon}</>
}

export type ActionButtonProps = ActionLook & ComponentProps<'button'> & { pressed?: boolean }

export function ActionButton({ variant, size, hcPrimary, loading, progressWords, prefixIcon, suffixIcon, pressed, className, children, onClick, type = 'button', ...rest }: ActionButtonProps) {
  const look = { variant, size, hcPrimary, loading, progressWords, prefixIcon, suffixIcon }
  return (
    <button
      type={type}
      aria-pressed={pressed}
      {...rest}
      aria-busy={loading || undefined}
      onClick={loading ? swallow : onClick}
      className={actionClass(look, className)}
    >
      {content(look, children)}
    </button>
  )
}

export type LinkActionButtonProps = ActionLook & Omit<ComponentProps<'a'>, 'href'> & { disabled?: boolean } & ({ to: To; href?: never; state?: unknown } | { href: string; to?: never; state?: never })

export function LinkActionButton({ variant, size, hcPrimary, loading, progressWords, prefixIcon, suffixIcon, disabled, className, children, onClick, to, href, state, ...rest }: LinkActionButtonProps) {
  const look = { variant, size, hcPrimary, loading, progressWords, prefixIcon, suffixIcon }
  const shut = disabled || loading
  const props = {
    ...rest,
    'aria-disabled': disabled || undefined,
    'aria-busy': loading || undefined,
    onClick: shut ? (e: MouseEvent<HTMLAnchorElement>) => swallow(e) : onClick,
    className: actionClass(look, className),
  }
  return to !== undefined
    ? <Link to={to} state={state} {...props}>{content(look, children)}</Link>
    : <a href={href} {...props}>{content(look, children)}</a>
}
