import { useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { IconButton } from '@/components/ui/IconButton'
import { MoreHorizontal } from '@/components/ui/icons'

import { useResourceDetail } from '@/components/ResourceDetailContext'
import { Menu, MenuDivider, MenuItem, MenuLabel } from '@/components/ui/Menu'
import { externalItem, VALUE_ROW } from './externalItem'
import { itemCount, openKeyStart, type MenuEntry, type ValueItems } from './valueItems'

// The one menu a value opens (a legend row's, a table row's, a log line's, a time series point, a stat tile): the console
// resources its labels name, then the dashboard's data links. Nothing of it is drawn in a panel's body until it is opened.

export interface Anchor {
  left: number
  right: number
  top: number
  bottom: number
}

interface ValueMenuProps {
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

/** The menu: ui/Menu hung from a rect (a value in a panel), so a panel's card does not clip it. */
export function ValueMenu({ items, entries = [], after = [], anchor, header, start = 'first', onClose, id, chipTestId = 'table-row-chip', linkTestId = 'table-row-link', listTestId = 'value-menu', trigger }: ValueMenuProps) {
  const { t } = useTranslation()
  const { open } = useResourceDetail()
  // what it was opened from: its button, else the drawing under the point the menu hangs from (read before the menu is drawn)
  const [from] = useState<Element | null>(() => trigger?.current ?? document.elementFromPoint?.(anchor.left, anchor.top) ?? document.activeElement)
  const close = (restoreFocus?: boolean) => onClose(!!restoreFocus)
  const hasLinks = items.links.length > 0 || !!items.unfilled?.length
  const hasChips = items.chips.length > 0
  const filters = items.filters ?? []
  const variables = items.variables ?? []
  const nav = items.nav ?? []
  // the AI entry ends a menu that has other things in it, and is no reason for a menu of its own
  const askOn = !!items.ask && itemCount(items) > 0
  return (
    <Menu
      aria-label={t('dashboards.links.valueActions')}
      id={id}
      at={anchor}
      from={from}
      anchorRef={trigger}
      align="end"
      startAt={start}
      keepFocus
      onClose={close}
      className="max-h-[min(60vh,calc(100vh-1rem))]! w-[240px]"
      testId={listTestId}
    >
      {header && <MenuLabel testId="value-menu-header">{header}</MenuLabel>}
      {entries.map((e) => <MenuItem key={e.key} href={e.href} newTab={e.newTab} className={VALUE_ROW} title={e.title} ariaLabel={e.ariaLabel} onSelect={e.onSelect} testId={e.testId}>{e.label}</MenuItem>)}
      {items.chips.map((c) => (
        <MenuItem key={c.label} plain className={VALUE_ROW} testId={chipTestId} data={{ 'data-kind': c.kind }} title={c.name}
          ariaLabel={t('dashboards.links.rowChip', { kind: c.kind, name: c.name })} onSelect={() => open({ kind: c.kind, name: c.name, namespace: c.namespace })}>
          <span className="font-medium text-fg-neutral">{c.kind}</span>
          <span className="min-w-0 truncate text-fg-neutral-muted">{c.name}</span>
        </MenuItem>
      ))}
      {hasLinks && (hasChips || entries.length > 0) && <MenuDivider />}
      {hasLinks && <span className="sr-only">{t('dashboards.links.dataLinks')}</span>}
      {items.links.map((l, i) => (l.target.kind === 'external'
        ? externalItem(l.target.href, l.title, `l${i}`, linkTestId, () => onClose(false))
        : <MenuItem key={`l${i}`} href={l.target.path} newTab={l.newTab} className={VALUE_ROW} title={l.title} testId={linkTestId}>{l.title}</MenuItem>))}
      {items.unfilled?.map((l, i) => <MenuItem key={`u${i}`} disabled className={VALUE_ROW} title={l.name} testId="address-as-text">{l.title}</MenuItem>)}
      {nav.length > 0 && (hasChips || hasLinks || entries.length > 0) && <MenuDivider />}
      {nav.map((n) => {
        const text = t(`dashboards.valueMenu.nav.${n.id}`, { field: n.field ?? '', interpolation: { escapeValue: false } })
        const why = n.why ? t(`dashboards.valueMenu.navWhy.${n.why}`) : ''
        return (
          <MenuItem key={n.id} href={n.href} disabled={!!why} className={`${VALUE_ROW} ${why ? 'opacity-60' : ''}`} title={why ? `${text}: ${why}` : text} onSelect={n.href ? undefined : n.run} testId="value-menu-nav" data={{ 'data-nav': n.id }}>
            <span className="min-w-0 truncate">{text}</span>
            {why && <span className="text-xs text-fg-neutral-muted" data-testid="value-menu-why">{why}</span>}
          </MenuItem>
        )
      })}
      {(filters.length > 0 || variables.length > 0) && (hasChips || hasLinks || nav.length > 0 || entries.length > 0) && <MenuDivider />}
      {filters.map((f) => {
        const out = f.operator === '!='
        const text = t(out ? 'dashboards.valueMenu.filterOut' : 'dashboards.valueMenu.filterFor', { key: f.key, value: f.value, interpolation: { escapeValue: false } })
        const why = f.why ? t(`dashboards.valueMenu.filterWhy.${f.why}`, { defaultValue: f.why }) : ''
        return (
          <MenuItem key={`f${f.operator}${f.key}`} plain checked={!!f.pressed} disabled={!!why} className={`${VALUE_ROW} ${why ? 'opacity-60' : ''}`}
            title={why ? `${text}: ${why}` : text} onSelect={f.run} testId={out ? 'value-menu-filter-out' : 'value-menu-filter'} data={{ 'data-key': f.key }}>
            <span className="min-w-0 truncate">{text}</span>
            {why && <span className="text-xs text-fg-neutral-muted" data-testid="value-menu-why">{why}</span>}
          </MenuItem>
        )
      })}
      {variables.map((v) => {
        const text = t(v.unset ? 'dashboards.valueMenu.varUnset' : 'dashboards.valueMenu.varSet', { name: v.variable, value: v.value, interpolation: { escapeValue: false } })
        return <MenuItem key={`v${v.variable}`} className={VALUE_ROW} title={text} onSelect={v.run} testId={v.unset ? 'value-menu-var-unset' : 'value-menu-var-set'} data={{ 'data-variable': v.variable }}>{text}</MenuItem>
      })}
      {(after.length > 0 || askOn) && (hasChips || hasLinks || nav.length > 0 || filters.length > 0 || variables.length > 0 || entries.length > 0) && <MenuDivider />}
      {after.map((e) => <MenuItem key={e.key} className={VALUE_ROW} title={e.title} ariaLabel={e.ariaLabel} onSelect={e.onSelect} testId={e.testId}>{e.label}</MenuItem>)}
      {askOn && <MenuItem className={VALUE_ROW} onSelect={items.ask} testId="value-menu-ask">{t('dashboards.valueMenu.ask')}</MenuItem>}
    </Menu>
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
      <IconButton
        ref={button}
        size="tiny"
        icon={<MoreHorizontal aria-hidden className="h-3.5 w-3.5" />}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={!!open}
        aria-controls={open ? menuId : undefined}
        className={`-my-1 opacity-0 focus-visible:opacity-100 group-hover/vrow:opacity-100 group-focus-within/vrow:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100 ${className}`}
        onClick={() => (open ? close(false) : show('first'))}
        onKeyDown={onKey}
        data-testid={testId}
      />
      {open && <ValueMenu id={menuId} items={items} entries={entries} after={after} header={header} anchor={open.anchor} start={open.start} onClose={close} chipTestId={chipTestId} linkTestId={linkTestId} trigger={button} />}
    </>
  )
}
