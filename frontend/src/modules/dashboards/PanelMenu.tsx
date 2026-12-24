import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { EllipsisVertical } from 'lucide-react'

import { menuHost, scrollMovesButton, useMenuLayer } from '@/hooks/menuLayer'
import RuleDraftMenuItem from './alerts/RuleDraftMenuItem'
import { keyClosesToTrigger, menuKeyTarget, startItem } from './panels/valueItems'
import { QUICK_KEYS, type QuickKey } from './quickView'

// What the view lets a panel's menu do, each a function of the view's state (the address, the edit mode, the floating
// chat); a missing one leaves its item out.
export interface PanelActions {
  // the panel opened large (a modal over the dashboard)
  enlarge?: () => void
  // the panel's editor (the view's edit mode)
  edit?: () => void
  // goes to an Explore address (what the "p x" key does with the menu's Explore item)
  openExplore?: (to: string) => void
  // the panel's editor with its suggested chart kinds open (offered on the panel when the answer fits no number kind)
  suggest?: () => void
  // the address of the dashboard on this panel, with the range and variables as they are, to the clipboard
  copyLink?: () => void
  // the floating chat opened with this panel as what it is asked about
  ask?: () => void
  // the AI's explanation of the panel (one request, made when it is opened)
  explain?: (fromDefault?: readonly string[]) => void
  // the panel's editor opened with the AI help's fix run on what the preview shows (an error or an empty block)
  fix?: () => void
  // a span dragged on a drawing's time axis
  zoom?: (fromMs: number, toMs: number) => void
  // the address state a heatmap keeps its chosen area in (key hm.<panel name>): the text now in the address, and the way to write or take it out
  area?: { value: string | null; set: (text: string | null) => void }
  // the panel's look to the browser's clipboard of styles; paste writes it over this panel (the edit mode only); presets opens the named ones
  copyStyle?: () => void
  pasteStyle?: () => void
  presets?: () => void
  // the whole panel to the browser's clipboard, for another dashboard's edit mode to paste
  copyPanel?: () => void
  // the panel's own relative time and shift, for the person looking (not saved)
  timeSettings?: () => void
  // the edit mode only: the panel editor, at its library part, where the panel is made a library panel
  newLibraryPanel?: () => void
  // an alert rule draft from the panel's query: the cluster it reads and what opens the draft window; the line shows only once its sources are known
  ruleDraft?: { cluster: string; open: () => void }
  // the filters applied to this panel's reads (named variables and ad hoc filters), as a mark on its header with the words that say which
  filterBadge?: { count: number; text: string }
  // quick toggles for the person looking (not saved): what the panel draws now for each, and a key turned over
  quick?: { value: (key: QuickKey) => boolean; toggle: (key: QuickKey) => void }
  // the small window for the panel's unit, range and thresholds, saved into the dashboard (offered only to a person who may change it)
  quickEdit?: () => void
  // why the item is there and off (a library panel is changed in the library), with the words that say so
  quickEditBlocked?: string
  // this panel left out of the ad hoc filters, for the person looking (not offered where the dashboard itself leaves it out)
  adhoc?: { off: boolean; toggle: () => void }
  // the panel as a PNG or a one-page PDF of what is drawn (reads nothing)
  picture?: (format: 'png' | 'pdf') => void
  // a logs panel's line: its address by the line's time (no text, no value), and the time the open address names
  lineLink?: (ts: string) => string | null
  focusLine?: string
  // a table's rows: the dashboard's variables for its links and for a click that sets one (the view only)
  rowEnv?: import('./panels/common').RowEnv
  // the dashboard's annotations, which a time series panel marks on its time axis
  annotations?: import('./annotations').AnnotationMark[]
  // the analyses of a time series panel (the view gives `ask`; the frame adds the others, which need the series it holds):
  // the range comparison and the trend card open a window, the bands switch on and off; none for a panel with nothing to analyse
  analysis?: {
    ask: (text: string) => void
    compare?: () => void
    bands?: { on: boolean; toggle: () => void }
    trend?: () => void
    // one series of the panel against the rest it draws
    versus?: () => void
    // the health strip under a panel with threshold steps: shown or hidden
    health?: { on: boolean; toggle: () => void }
  }
}

interface Props {
  label: string
  tableView: boolean
  canTable: boolean
  showQueries: boolean
  onTable: () => void
  onQueries: () => void
  // Explore's address of the panel's query; none leaves the item off
  explore: string | null
  // why Explore opens nothing (the item is there, off, with the reason under it)
  exploreBlocked?: string
  // writes the answer as CSV; none (an answer with nothing to write) leaves the item off
  onCsv: (() => void) | null
  actions: PanelActions
}

const MENU_WIDTH = 224
const GAP = 4

// the list's buttons and links that can take the focus, in the order shown
const itemsOf = (list: HTMLElement | null) => Array.from(list?.querySelectorAll?.<HTMLElement>('button:not([disabled]), a[href]') ?? [])

// The panel's menu, a disclosure of its actions: Escape or a press outside closes it and the focus goes back to its button.
// The list is drawn on the page (a portal, fixed at the button), not inside the panel, whose card clips what is past its edge.
export default function PanelMenu({ label, tableView, canTable, showQueries, onTable, onQueries, explore, exploreBlocked, onCsv, actions }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState<{ left: number; top?: number; bottom?: number } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const layer = useMenuLayer()
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (!list.current?.contains(target) && !button.current?.contains(target)) setOpen(false)
    }
    // closed from under the keys: the focus goes back to the button rather than away with the list
    const away = () => {
      const inside = list.current?.contains(document.activeElement)
      setOpen(false)
      setAt(null)
      if (inside) button.current?.focus({ preventScroll: true })
    }
    // only a scroll that moves the button moves the list's place; the list's own, or a log following elsewhere, leaves it open
    const scrolled = (e: Event) => { if (!list.current?.contains(e.target as Node) && scrollMovesButton(e.target, button.current)) away() }
    document.addEventListener('pointerdown', onDown)
    window.addEventListener('resize', away)
    window.addEventListener('scroll', scrolled, true)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      window.removeEventListener('resize', away)
      window.removeEventListener('scroll', scrolled, true)
    }
  }, [open])
  // under the button, right edges level; above it when the list does not fit below
  useLayoutEffect(() => {
    if (!open || !button.current) return
    const r = button.current.getBoundingClientRect()
    const height = list.current?.offsetHeight ?? 0
    const left = Math.max(GAP, Math.min(r.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - GAP))
    setAt(r.bottom + GAP + height > window.innerHeight && r.top - GAP - height > 0 ? { left, bottom: window.innerHeight - r.top + GAP } : { left, top: r.bottom + GAP })
  }, [open])
  const start = useRef<'first' | 'last'>('first')
  // the first item (or the last) takes the focus once the list is placed: it is drawn at the end of the page, where Tab would not reach it
  const placed = at !== null
  useEffect(() => {
    if (!open || !placed) return
    const all = itemsOf(list.current)
    const first = startItem(start.current, all.length)
    if (first !== null) all[first]?.focus()
  }, [open, placed])
  const close = () => {
    setOpen(false)
    setAt(null)
    button.current?.focus()
  }
  const onListKey = (e: ReactKeyboardEvent) => {
    if (keyClosesToTrigger(e.key)) {
      // Tab too: the focus goes back to the button first, so Tab moves on from it; it goes on up, to a window that keeps Tab in
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
      }
      close()
      return
    }
    const all = itemsOf(list.current)
    const to = menuKeyTarget(e.key, all.length, all.indexOf(document.activeElement as HTMLElement))
    if (to === null) return
    e.preventDefault()
    e.stopPropagation()
    all[to]?.focus()
  }
  const run = (fn: () => void) => () => {
    fn()
    close()
  }
  const item = 'block w-full min-h-6 rounded-md px-2 py-1 text-left text-xs text-slate-100 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-primary-400'
  return (
    <div onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); close() } }}>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={menuId}
        className="flex h-6 w-6 items-center justify-center rounded-md text-slate-400 hover:bg-slate-700 hover:text-ink focus-visible:outline-2 focus-visible:outline-primary-400"
        onClick={() => { start.current = 'first'; setAt(null); setOpen((v) => !v) }}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          start.current = e.key === 'ArrowUp' ? 'last' : 'first'
          setOpen(true)
        }}
        data-testid="panel-menu"
      >
        <EllipsisVertical aria-hidden className="h-4 w-4" />
      </button>
      {open && createPortal(
        <div
          ref={list}
          id={menuId}
          style={{ position: 'fixed', zIndex: layer, width: MENU_WIDTH, left: at?.left ?? 0, top: at?.top, bottom: at?.bottom, visibility: at ? 'visible' : 'hidden' }}
          onKeyDown={onListKey}
          className="max-h-[calc(100vh-1rem)] overflow-auto rounded-lg border border-control bg-slate-800 p-1 shadow-lg"
          data-testid="panel-menu-list"
        >
          {actions.enlarge && <button type="button" className={item} onClick={run(actions.enlarge)} data-testid="panel-menu-enlarge">{t('dashboards.panel.enlarge')}</button>}
          {actions.edit && <button type="button" className={item} onClick={run(actions.edit)} data-testid="panel-menu-edit">{t('dashboards.panel.editPanel')}</button>}
          <button type="button" className={item} onClick={run(onQueries)} data-testid="panel-menu-queries">{showQueries ? t('dashboards.panel.hideQueries') : t('dashboards.panel.showQueries')}</button>
          {canTable && <button type="button" className={item} onClick={run(onTable)} data-testid="panel-menu-table">{tableView ? t('dashboards.panel.showChart') : t('dashboards.panel.showTable')}</button>}
          {actions.timeSettings && <button type="button" className={item} onClick={run(actions.timeSettings)} data-testid="panel-menu-time">{t('dashboards.panel.timeSettings')}</button>}
          {explore && !exploreBlocked && <Link to={explore} className={item} onClick={() => setOpen(false)} data-testid="panel-menu-explore">{t('dashboards.panel.openInExplore')}</Link>}
          {explore && exploreBlocked && (
            <div data-testid="panel-menu-explore-blocked">
              <button type="button" disabled className={`${item} cursor-not-allowed opacity-60`}>{t('dashboards.panel.openInExplore')}</button>
              <p className="px-2 pb-1 text-xs text-slate-400">{exploreBlocked}</p>
            </div>
          )}
          {actions.copyStyle && <button type="button" className={item} onClick={run(actions.copyStyle)} data-testid="panel-menu-copy-style">{t('dashboards.panel.copyStyle')}</button>}
          {actions.pasteStyle && <button type="button" className={item} onClick={run(actions.pasteStyle)} data-testid="panel-menu-paste-style">{t('dashboards.panel.pasteStyle')}</button>}
          {actions.presets && <button type="button" className={item} onClick={run(actions.presets)} data-testid="panel-menu-presets">{t('dashboards.panel.stylePresets')}</button>}
          {actions.copyPanel && <button type="button" className={item} onClick={run(actions.copyPanel)} data-testid="panel-menu-copy-panel">{t('dashboards.panel.copyPanel')}</button>}
          {actions.newLibraryPanel && <button type="button" className={item} onClick={run(actions.newLibraryPanel)} data-testid="panel-menu-new-library">{t('dashboards.panel.newLibraryPanel')}</button>}
          {actions.ruleDraft && <RuleDraftMenuItem cluster={actions.ruleDraft.cluster} className={item} onOpen={run(actions.ruleDraft.open)} />}
          {actions.picture && (
            <>
              <button type="button" className={item} onClick={run(() => actions.picture?.('png'))} data-testid="panel-menu-png">{t('dashboards.panel.picturePng')}</button>
              <button type="button" className={item} onClick={run(() => actions.picture?.('pdf'))} data-testid="panel-menu-pdf">{t('dashboards.panel.picturePdf')}</button>
            </>
          )}
          {actions.copyLink && <button type="button" className={item} onClick={run(actions.copyLink)} data-testid="panel-menu-link">{t('dashboards.panel.copyLink')}</button>}
          {onCsv && <button type="button" className={item} onClick={run(onCsv)} data-testid="panel-menu-csv">{t('dashboards.panel.csv')}</button>}
          {(actions.analysis?.compare || actions.analysis?.bands || actions.analysis?.trend || actions.analysis?.health) && (
            <div role="group" aria-label={t('dashboards.analysis.group')} data-testid="panel-menu-analysis">
              <p className="px-2 pt-1 text-xs text-slate-400">{t('dashboards.analysis.group')}</p>
              {actions.analysis.compare && <button type="button" className={item} onClick={run(actions.analysis.compare)} data-testid="panel-menu-compare">{t('dashboards.analysis.compare')}</button>}
              {actions.analysis.bands && <button type="button" className={item} aria-pressed={actions.analysis.bands.on} onClick={run(actions.analysis.bands.toggle)} data-testid="panel-menu-bands">{actions.analysis.bands.on ? t('dashboards.analysis.bandsOff') : t('dashboards.analysis.bandsOn')}</button>}
              {actions.analysis.health && <button type="button" className={item} aria-pressed={actions.analysis.health.on} onClick={run(actions.analysis.health.toggle)} data-testid="panel-menu-health">{actions.analysis.health.on ? t('dashboards.analysis.health.hide') : t('dashboards.analysis.health.show')}</button>}
              {actions.analysis.trend && <button type="button" className={item} onClick={run(actions.analysis.trend)} data-testid="panel-menu-trend">{t('dashboards.analysis.trend')}</button>}
              {actions.analysis.versus && <button type="button" className={item} onClick={run(actions.analysis.versus)} data-testid="panel-menu-versus">{t('dashboards.analysis.versus')}</button>}
            </div>
          )}
          {(actions.quickEdit || actions.quickEditBlocked) && (
            <div role="group" aria-label={t('dashboards.quick.edit.group')} className="mt-1 border-t border-control pt-1" data-testid="panel-menu-quick-edit-group">
              <p className="px-2 pt-1 text-xs text-slate-400">{t('dashboards.quick.edit.group')}</p>
              {actions.quickEdit && <button type="button" className={item} onClick={run(actions.quickEdit)} data-testid="panel-menu-quick-edit">{t('dashboards.quick.edit.item')}</button>}
              {!actions.quickEdit && actions.quickEditBlocked && (
                <div data-testid="panel-menu-quick-edit-blocked">
                  <button type="button" disabled className={`${item} cursor-not-allowed opacity-60`}>{t('dashboards.quick.edit.item')}</button>
                  <p className="px-2 pb-1 text-xs text-slate-400">{actions.quickEditBlocked}</p>
                </div>
              )}
            </div>
          )}
          {(actions.quick || actions.adhoc) && (
            <div role="group" aria-label={t('dashboards.quick.group')} className="mt-1 border-t border-control pt-1" data-testid="panel-menu-quick">
              <p className="px-2 pt-1 text-xs text-slate-400">{t('dashboards.quick.group')}</p>
              {actions.quick && QUICK_KEYS.map((k) => {
                const on = actions.quick?.value(k) ?? false
                return <button key={k} type="button" className={item} onClick={run(() => actions.quick?.toggle(k))} data-testid={`panel-menu-quick-${k}`}>{t(`dashboards.quick.${k}.${on ? 'hide' : 'show'}`)}</button>
              })}
              {actions.adhoc && <button type="button" className={item} onClick={run(actions.adhoc.toggle)} data-testid="panel-menu-adhoc">{actions.adhoc.off ? t('dashboards.quick.adhocOn') : t('dashboards.quick.adhocOff')}</button>}
            </div>
          )}
          {actions.explain && <button type="button" className={item} onClick={run(actions.explain)} data-testid="panel-menu-explain">{t('dashboards.ai.explain')}</button>}
          {actions.ask &&<button type="button" className={item} onClick={run(actions.ask)} data-testid="panel-menu-ask">{t('dashboards.panel.askAI')}</button>}
        </div>,
        menuHost(button.current),
      )}
    </div>
  )
}
