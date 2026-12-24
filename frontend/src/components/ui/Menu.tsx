// Shaped after SEED menu and menu-item (@seed-design/css 3.7.1, Apache-2.0).
import {
  Children, isValidElement, useCallback, useContext, useEffect, useId, useRef,
  useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type ReactElement, type ReactNode, type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { Check } from '@/components/ui/icons'
import { menuHost, useMenuLayer } from '@/hooks/menuLayer'
import { useAnchored, type AnchorRect } from './anchored'
import { MenuContext } from './menuContext'
import { menuStep, menuTypeahead } from './menuKeys'
import { useScrollEdges } from './useScrollEdges'
import { EXIT_MS, usePresence } from './usePresence'

export interface MenuProps {
  'aria-label': string
  // restoreFocus: true for Escape, Tab and a scroll or resize under the keys
  onClose: (restoreFocus?: boolean) => void
  // the button that opened it: placement, focus return, and presses on it are its own
  anchorRef?: RefObject<HTMLElement | null>
  // a point or a rect to hang from instead (a context menu, a value in a chart)
  at?: { x: number; y: number } | AnchorRect
  // what it was opened from when no button did (a drawing)
  from?: Element | null
  // the row that takes the focus first
  startAt?: 'first' | 'last'
  // the caller moves the focus itself, by what onClose says
  keepFocus?: boolean
  id?: string
  align?: 'start' | 'end'
  open?: boolean
  // the rows stay in the page, hidden, while the menu is closed
  keepMounted?: boolean
  // places and sizes only (width, min width)
  className?: string
  testId?: string
  children: ReactNode
}

export function Menu(props: MenuProps) {
  const { present, closing } = usePresence(props.open ?? true, EXIT_MS.menu)
  if (present) return <MenuList {...props} closing={closing} />
  if (!props.keepMounted) return null
  const { id, testId, className = '', children } = props
  return (
    <div hidden id={id} role="menu" aria-label={props['aria-label']} data-testid={testId} className={`menu ${className}`} onClick={(e) => e.stopPropagation()}>
      {dangerLast(children)}
    </div>
  )
}

// a row that removes something goes to the last group, under its own line
function dangerLast(children: ReactNode): ReactNode {
  const all = Children.toArray(children)
  const critical = (c: ReactNode) => isValidElement(c) && c.type === MenuItem && (c as ReactElement<MenuItemProps>).props.tone === 'critical'
  const removes = all.filter(critical)
  if (removes.length === 0 || removes.length === all.length) return all
  const rest = all.filter((c) => !critical(c))
  const divider = (c: ReactNode) => isValidElement(c) && c.type === MenuDivider
  while (rest.length && divider(rest[rest.length - 1])) rest.pop()
  return [...rest, <MenuDivider key="danger-divider" />, ...removes]
}

const items = (root: HTMLElement | null) => [...(root?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])]

function MenuList({ 'aria-label': label, onClose, anchorRef, at, from, startAt = 'first', keepFocus, id, align, className = '', testId, children, closing }: MenuProps & { closing: boolean }) {
  const layer = useMenuLayer()
  const { ref, style, side, placed } = useAnchored({ anchorRef, at, from, align, onClose, open: !closing, swallow: true, matchWidth: !at, cap: Infinity })
  useScrollEdges(ref)
  // once: what opened it may leave the page while the menu is open
  const [host] = useState(() => (typeof document === 'undefined' ? null : menuHost(anchorRef?.current ?? from)))
  const typed = useRef({ text: '', at: 0 })

  const close = useCallback((restoreFocus = true) => {
    onClose(restoreFocus)
    if (!keepFocus) anchorRef?.current?.focus()
  }, [onClose, anchorRef, keepFocus])

  useEffect(() => {
    if (placed && !closing) items(ref.current).at(startAt === 'last' ? -1 : 0)?.focus()
  }, [placed, closing, ref, startAt])

  // capture: before the Escape of the window or drawer around it, which stays open
  useEffect(() => {
    if (closing) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.stopPropagation()
      e.preventDefault()
      close()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [closing, close])

  const onKeyDown = (e: ReactKeyboardEvent) => {
    // Tab leaves the menu from its button
    if (e.key === 'Tab') { close(); return }
    const list = items(ref.current)
    const now = list.indexOf(document.activeElement as HTMLElement)
    let next = menuStep(e.key, now, list.length)
    if (next === null && e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const fresh = e.timeStamp - typed.current.at > 500
      typed.current = { text: (fresh ? '' : typed.current.text) + e.key, at: e.timeStamp }
      next = menuTypeahead(typed.current.text, list.map((el) => el.textContent ?? ''), now)
    }
    if (next === null) return
    e.preventDefault()
    list[next].focus()
  }

  const layered = (
    <MenuContext.Provider value={close}>
      <div
        ref={ref}
        id={id}
        role="menu"
        aria-label={label}
        data-testid={testId}
        data-side={side}
        data-closing={closing ? '' : undefined}
        inert={closing || undefined}
        className={`menu menu-float overflow-y-auto ${className}`}
        style={{ ...style, zIndex: layer }}
        onKeyDown={onKeyDown}
        // a portal's presses still bubble to the row or window it was opened from
        onClick={(e) => e.stopPropagation()}
      >
        {dangerLast(children)}
      </div>
    </MenuContext.Provider>
  )
  // a render to text has no page to portal into
  return host ? createPortal(layered, host) : layered
}

export interface MenuItemProps {
  children: ReactNode
  onSelect?: () => void
  to?: string
  tone?: 'neutral' | 'critical'
  icon?: ReactNode
  hint?: ReactNode
  // a choice that is on or off: the row becomes a menuitemcheckbox
  checked?: boolean
  // stays in the arrow order, says it cannot be used, does nothing
  disabled?: boolean
  // why a disabled row is off, shown under it; testId then names the two together
  reason?: ReactNode
  // an action that is switched on or off and says so in its words
  pressed?: boolean
  // false keeps the menu open (ticking several)
  closeOnSelect?: boolean
  title?: string
  testId?: string
  // an address outside the router
  href?: string
  newTab?: boolean
  ariaLabel?: string
  data?: Record<`data-${string}`, string | undefined>
  // places and sizes only (a denser row)
  className?: string
  // the children are the row's own parts, not one label
  plain?: boolean
}

export function MenuItem({ children, onSelect, to, href, newTab, tone = 'neutral', icon, hint, checked, disabled, closeOnSelect = true, title, ariaLabel, data, className = '', plain, testId, reason, pressed }: MenuItemProps) {
  const close = useContext(MenuContext)
  const reasonId = useId()
  const why = disabled ? reason : undefined
  const press = (e: MouseEvent) => {
    if (disabled) { e.preventDefault(); return }
    if (closeOnSelect) close(false)
    onSelect?.()
  }
  const inside = (
    <>
      {icon && <span aria-hidden="true" className="flex shrink-0">{icon}</span>}
      {plain ? children : <span className="min-w-0 truncate">{children}</span>}
      {hint && <span className="ml-auto shrink-0 pl-4 text-xs text-fg-neutral-muted">{hint}</span>}
      {checked && <Check aria-hidden="true" className={`h-4 w-4 shrink-0 text-fg-brand ${hint ? '' : 'ml-auto'}`} />}
    </>
  )
  const shared = {
    role: checked === undefined ? 'menuitem' : 'menuitemcheckbox',
    'aria-checked': checked,
    'aria-disabled': disabled || undefined,
    'aria-describedby': why ? reasonId : undefined,
    'aria-pressed': pressed,
    tabIndex: -1,
    title,
    'aria-label': ariaLabel,
    ...data,
    'data-testid': why ? undefined : testId,
    className: `menu-item ${tone === 'critical' ? 'menu-item-danger' : ''} ${className}`,
    onClick: press,
  }
  if (to && !disabled) return <Link {...shared} to={to} {...(newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{inside}</Link>
  if (href && !disabled) return <a {...shared} href={href} {...(newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{inside}</a>
  const row = <button type="button" {...shared}>{inside}</button>
  if (!why) return row
  return (
    <div role="presentation" data-testid={testId}>
      {row}
      <p id={reasonId} className="px-3 pb-1 text-xs text-fg-neutral-muted">{why}</p>
    </div>
  )
}

export function MenuLabel({ children, testId }: { children: ReactNode; testId?: string }) {
  return <div role="presentation" className="menu-label" data-testid={testId}>{children}</div>
}

export function MenuDivider() {
  return <div role="separator" className="menu-divider" />
}
