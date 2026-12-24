import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { MoreHorizontal } from 'lucide-react'

import { useResourceDetail } from '@/components/ResourceDetailContext'
import { menuHost, scrollMovesButton, useMenuLayer } from '@/hooks/menuLayer'
import { externalItem, MENU_ITEM } from './externalItem'
import { itemCount, keyClosesToTrigger, menuKeyTarget, openKeyStart, pressIsOutside, startItem, type MenuEntry, type ValueItems } from './valueItems'

// The one menu a value opens (a legend row's, a table row's, a log line's, a time series point, a stat tile): the console
// resources its labels name, then the dashboard's data links. Nothing of it is drawn in a panel's body until it is opened.

export interface Anchor {
  left: number
  right: number
  top: number
  bottom: number
}

const MENU_WIDTH = 240
const GAP = 4
const ITEM = MENU_ITEM

interface MenuProps {
  items: ValueItems
  // entries before the chips (a log line's own)
  entries?: MenuEntry[]
  // buttons after the data links, behind a line (the AI's)
  after?: MenuEntry[]
  anchor: Anchor
  // a line before the items that takes no focus (the point's name and value)
  header?: ReactNode
  start?: 'first' | 'last'
  onClose: (restoreFocus: boolean) => void
  id?: string
  chipTestId?: string
  linkTestId?: string
  listTestId?: string
  // the button that opened it: a press on it is its own toggle, not "outside"
  trigger?: RefObject<HTMLElement | null>
}

/** The menu: drawn on the page (a portal, fixed at the anchor) so a panel's card does not clip it; above the anchor when there is no room below. */
export function ValueMenu({ items, entries = [], after = [], anchor, header, start = 'first', onClose, id, chipTestId = 'table-row-chip', linkTestId = 'table-row-link', listTestId = 'value-menu', trigger }: MenuProps) {
  const { t } = useTranslation()
  const { open } = useResourceDetail()
  const list = useRef<HTMLDivElement>(null)
  const layer = useMenuLayer()
  // what it was opened from: its button, else the drawing under the point the menu hangs from (read before the menu is drawn)
  const [from] = useState<Element | null>(() => trigger?.current ?? document.elementFromPoint?.(anchor.left, anchor.top) ?? document.activeElement)
  // inside the window or drawer that holds what opened it, so a screen reader does not take it for something outside
  const [host] = useState(() => menuHost(from))
  const [at, setAt] = useState<{ left: number; top?: number; bottom?: number } | null>(null)
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (pressIsOutside(e.target as Node, list.current, trigger?.current)) onClose(false)
    }
    // closed from under the keys: the focus goes back to the opener rather than away with the list
    const away = () => onClose(!!list.current?.contains(document.activeElement))
    // the list's own scroll leaves it open, and so does one elsewhere that does not move what it was opened from
    const scrolled = (e: Event) => {
      if (list.current?.contains(e.target as Node)) return
      const source = trigger?.current ?? from
      if (source && !scrollMovesButton(e.target, source)) return
      away()
    }
    document.addEventListener('pointerdown', onDown)
    window.addEventListener('resize', away)
    window.addEventListener('scroll', scrolled, true)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      window.removeEventListener('resize', away)
      window.removeEventListener('scroll', scrolled, true)
    }
  }, [onClose, trigger, from])
  useLayoutEffect(() => {
    const height = list.current?.offsetHeight ?? 0
    const left = Math.max(GAP, Math.min(anchor.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - GAP))
    setAt(anchor.bottom + GAP + height > window.innerHeight && anchor.top - GAP - height > 0 ? { left, bottom: window.innerHeight - anchor.top + GAP } : { left, top: anchor.bottom + GAP })
  }, [anchor])
  const menuItems = () => Array.from(list.current?.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]') ?? [])
  // the first item (or the last) takes the focus once the menu is placed
  const placed = at !== null
  useEffect(() => {
    if (!placed) return
    const all = menuItems()
    const first = startItem(start, all.length)
    if (first !== null) all[first]?.focus()
  }, [placed, start])
  const onKey = (e: ReactKeyboardEvent) => {
    if (keyClosesToTrigger(e.key)) {
      // Tab too: the focus goes back to the trigger first, so Tab moves on from it and not from the end of the page
      if (e.key === 'Escape') {
        e.stopPropagation()
        e.preventDefault()
      }
      onClose(true)
      return
    }
    const all = menuItems()
    const target = menuKeyTarget(e.key, all.length, all.indexOf(document.activeElement as HTMLElement))
    if (target !== null) {
      e.preventDefault()
      all[target]?.focus()
    }
  }
  const done = (fn?: () => void) => () => {
    fn?.()
    onClose(false)
  }
  const hasLinks = items.links.length > 0
  const hasChips = items.chips.length > 0
  const filters = items.filters ?? []
  const variables = items.variables ?? []
  const nav = items.nav ?? []
  // the AI entry ends a menu that has other things in it, and is no reason for a menu of its own
  const askOn = !!items.ask && itemCount(items) > 0
  return createPortal(
    <div
      ref={list}
      id={id}
      role="menu"
      style={{ position: 'fixed', zIndex: layer, width: MENU_WIDTH, left: at?.left ?? 0, top: at?.top, bottom: at?.bottom, visibility: at ? 'visible' : 'hidden' }}
      onKeyDown={onKey}
      className="max-h-[min(60vh,calc(100vh-1rem))] overflow-auto rounded-lg border border-control bg-slate-800 p-1 shadow-lg"
      data-testid={listTestId}
    >
      {header && <div className="px-2 py-1 text-xs text-slate-400" data-testid="value-menu-header">{header}</div>}
      {entries.map((e) => (e.href
        ? <a key={e.key} role="menuitem" href={e.href} {...(e.newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})} className={ITEM} title={e.title} aria-label={e.ariaLabel} onClick={done(e.onSelect)} data-testid={e.testId}>{e.label}</a>
        : <button key={e.key} type="button" role="menuitem" className={ITEM} title={e.title} aria-label={e.ariaLabel} onClick={done(e.onSelect)} data-testid={e.testId}>{e.label}</button>))}
      {items.chips.map((c) => (
        <button key={c.label} type="button" role="menuitem" className={ITEM} data-testid={chipTestId} data-kind={c.kind} title={c.name}
          aria-label={t('dashboards.links.rowChip', { kind: c.kind, name: c.name })} onClick={done(() => open({ kind: c.kind, name: c.name, namespace: c.namespace }))}>
          <span className="font-medium text-ink">{c.kind}</span>
          <span className="min-w-0 truncate text-slate-400">{c.name}</span>
        </button>
      ))}
      {hasLinks && (hasChips || entries.length > 0) && <div role="separator" className="my-1 border-t border-hairline" />}
      {hasLinks && <span className="sr-only">{t('dashboards.links.dataLinks')}</span>}
      {items.links.map((l, i) => (l.target.kind === 'external'
        ? externalItem(l.target.href, l.title, `l${i}`, linkTestId, () => onClose(false))
        : <a key={`l${i}`} role="menuitem" href={l.target.path} {...(l.newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})} className={ITEM} title={l.title} onClick={() => onClose(false)} data-testid={linkTestId}>
          <span className="min-w-0 truncate">{l.title}</span>
        </a>))}
      {nav.length > 0 && (hasChips || hasLinks || entries.length > 0) && <div role="separator" className="my-1 border-t border-hairline" />}
      {nav.map((n) => {
        const text = t(`dashboards.valueMenu.nav.${n.id}`, { field: n.field ?? '', interpolation: { escapeValue: false } })
        return n.href
          ? <a key={n.id} role="menuitem" href={n.href} className={ITEM} title={text} onClick={() => onClose(false)} data-testid="value-menu-nav" data-nav={n.id}><span className="min-w-0 truncate">{text}</span></a>
          : <button key={n.id} type="button" role="menuitem" className={ITEM} title={text} onClick={done(n.run)} data-testid="value-menu-nav" data-nav={n.id}><span className="min-w-0 truncate">{text}</span></button>
      })}
      {(filters.length > 0 || variables.length > 0) && (hasChips || hasLinks || nav.length > 0 || entries.length > 0) && <div role="separator" className="my-1 border-t border-hairline" />}
      {filters.map((f) => {
        const out = f.operator === '!='
        const text = t(out ? 'dashboards.valueMenu.filterOut' : 'dashboards.valueMenu.filterFor', { key: f.key, value: f.value, interpolation: { escapeValue: false } })
        const why = f.why ? t(`dashboards.valueMenu.filterWhy.${f.why}`, { defaultValue: f.why }) : ''
        return (
          <button key={`f${f.operator}${f.key}`} type="button" role="menuitemcheckbox" aria-checked={f.pressed} aria-disabled={why ? true : undefined} className={`${ITEM} ${why ? 'opacity-60' : ''}`}
            title={why ? `${text}: ${why}` : text} onClick={why ? undefined : done(f.run)} data-testid={out ? 'value-menu-filter-out' : 'value-menu-filter'} data-key={f.key}>
            <span aria-hidden className="w-3 shrink-0 text-primary-400">{f.pressed ? '✓' : ''}</span>
            <span className="min-w-0 truncate">{text}</span>
            {why && <span className="text-xs text-slate-400" data-testid="value-menu-why">{why}</span>}
          </button>
        )
      })}
      {variables.map((v) => (
        <button key={`v${v.variable}`} type="button" role="menuitem" className={ITEM} onClick={done(v.run)} data-testid={v.unset ? 'value-menu-var-unset' : 'value-menu-var-set'} data-variable={v.variable}
          title={t(v.unset ? 'dashboards.valueMenu.varUnset' : 'dashboards.valueMenu.varSet', { name: v.variable, value: v.value, interpolation: { escapeValue: false } })}>
          <span className="min-w-0 truncate">{t(v.unset ? 'dashboards.valueMenu.varUnset' : 'dashboards.valueMenu.varSet', { name: v.variable, value: v.value, interpolation: { escapeValue: false } })}</span>
        </button>
      ))}
      {(after.length > 0 || askOn) && (hasChips || hasLinks || nav.length > 0 || filters.length > 0 || variables.length > 0 || entries.length > 0) && <div role="separator" className="my-1 border-t border-hairline" />}
      {after.map((e) => (
        <button key={e.key} type="button" role="menuitem" className={ITEM} title={e.title} aria-label={e.ariaLabel} onClick={done(e.onSelect)} data-testid={e.testId}>{e.label}</button>
      ))}
      {askOn && (
        <button type="button" role="menuitem" className={ITEM} onClick={done(items.ask)} data-testid="value-menu-ask">
          <span className="min-w-0 truncate">{t('dashboards.valueMenu.ask')}</span>
        </button>
      )}
    </div>,
    host,
  )
}

interface ButtonProps {
  // what the trigger names: a series, a row, a line
  name: string
  items: ValueItems
  entries?: MenuEntry[]
  after?: MenuEntry[]
  header?: ReactNode
  testId: string
  chipTestId?: string
  linkTestId?: string
  className?: string
  // the trigger's name when "Links for {name}" does not fit (a log line's)
  label?: string
}

/** The `⋯` at the end of a row: seen while the pointer or the focus is in the row (the row carries `group/vrow`), while its menu is open and always without a pointer; it keeps its place in the Tab order. */
export function ValueMenuButton({ name, items, entries, after, header, testId, chipTestId, linkTestId, className = '', label: given }: ButtonProps) {
  const { t } = useTranslation()
  const button = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const [open, setOpen] = useState<{ anchor: Anchor; start: 'first' | 'last' } | null>(null)
  const show = (start: 'first' | 'last') => {
    const r = button.current?.getBoundingClientRect()
    if (r) setOpen({ anchor: { left: r.left, right: r.right, top: r.top, bottom: r.bottom }, start })
  }
  const onKey = (e: ReactKeyboardEvent) => {
    const start = openKeyStart(e.key)
    if (!start) return
    e.preventDefault()
    show(start)
  }
  const close = (restore: boolean) => {
    setOpen(null)
    if (restore) button.current?.focus()
  }
  if (itemCount(items) === 0 && !entries?.length && !after?.length) return null
  const label = given ?? t('dashboards.links.menuFor', { name })
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={!!open}
        aria-controls={open ? menuId : undefined}
        className={`-my-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 opacity-0 hover:bg-slate-700 hover:text-ink focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-primary-400 group-hover/vrow:opacity-100 group-focus-within/vrow:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100 ${className}`}
        onClick={() => (open ? close(false) : show('first'))}
        onKeyDown={onKey}
        data-testid={testId}
      >
        <MoreHorizontal aria-hidden className="h-3.5 w-3.5" />
      </button>
      {open && <ValueMenu id={menuId} items={items} entries={entries} after={after} header={header} anchor={open.anchor} start={open.start} onClose={close} chipTestId={chipTestId} linkTestId={linkTestId} trigger={button} />}
    </>
  )
}
