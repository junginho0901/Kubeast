import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUpDown, Columns3, Copy, GripVertical, Pencil, Trash2 } from 'lucide-react'

import type { Spec } from '../model'
import { editSections, fillRow, findPanel, ghostsOf, matchHeight, place, withItems, writeLayout, type EditItem, type EditSection } from './layoutEdit'
import { letGo, moveKey, sayStep, type Held, type MoveStep } from './moveKeys'
import { cellDelta, dragTarget, gridMetrics, type GridMetrics } from './pointer'
import { iconButtonClass } from './formText'
import './edit.css'

export interface LayoutEditorProps {
  layout: Spec['layout']
  // the panels' titles and kinds, by key
  panels: Record<string, { title: string; kind: string }>
  onLayout: (layout: Spec['layout']) => void
  onEdit: (panel: string) => void
  onDuplicate: (panel: string) => void
  onDelete: (panel: string) => void
  // the live edit (the view's edit mode): each box holds the panel as the view draws it, stays where it is while one is
  // held or dragged (an outline shows where it goes, so nothing is resized and no panel reads again until it is put
  // down), and has the row tools; without it each box is a plain box as the editor's layout tab draws it
  renderBody?: (panel: string) => ReactNode
}

// A section's items while a panel is held by the keyboard or dragged, before they are put down.
interface Live {
  section: number
  items: EditItem[]
}

interface Drag {
  panel: string
  section: number
  mode: 'move' | 'resize'
  startX: number
  startY: number
  start: EditItem[]
  // the section's items where the pointer is now
  items: EditItem[]
  metrics: GridMetrics
  moved: boolean
}

// The layout tab: each section's panels on the 24-column grid as boxes, each with a move button (a pointer drags it;
// the keyboard picks it up with Space or Enter and moves it with the arrows), a resize corner for the pointer, and the
// panel's Edit, Duplicate and Delete. A held or dragged panel is outlined (a dashed outline, the system's highlight
// under forced colours) and every step is said in the live region; nothing on the grid moves by animation.
export default function LayoutEditor({ layout, panels, onLayout, onEdit, onDuplicate, onDelete, renderBody }: LayoutEditorProps) {
  const { t } = useTranslation()
  const hintId = useId()
  const sections = useMemo(() => editSections(layout), [layout])
  const [held, setHeld] = useState<Held | null>(null)
  const [live, setLive] = useState<Live | null>(null)
  const [said, setSaid] = useState('')
  const [dragging, setDragging] = useState<string | null>(null)
  const drag = useRef<Drag | null>(null)
  const grids = useRef(new Map<number, HTMLDivElement>())
  const handles = useRef(new Map<string, HTMLButtonElement>())
  const titleOf = (panel: string) => panels[panel]?.title || panel

  // a layout changed from outside (Undo, a reread) lets go of a held or dragged panel: its items are the old layout's
  const [seen, setSeen] = useState(layout)
  if (seen !== layout) {
    setSeen(layout)
    setHeld(null)
    setLive(null)
    setDragging(null)
  }
  useEffect(() => { drag.current = null }, [layout])

  const itemsOf = (s: number) => (live && live.section === s ? live.items : sections[s].items)

  const commit = (section: number, items: EditItem[]) => {
    if (items !== sections[section].items) onLayout(writeLayout(withItems(sections, section, items), layout))
  }

  // the row tools: the panels of the panel's row spread over the 24 columns, or as tall as the tallest
  const tidy = (panel: string, how: (items: EditItem[], panel: string) => EditItem[]) => {
    const section = findPanel(sections, panel)?.section ?? 0
    commit(section, how(sections[section].items, panel))
    setSaid(t(how === fillRow ? 'dashboards.edit.live.filled' : 'dashboards.edit.live.matched', { title: titleOf(panel) }))
  }

  // the panel whose move button keeps the focus once it is put down or back by a key
  const refocus = useRef<string | null>(null)

  // a keyboard step on a panel's move button; keep: the focus stays there after a drop (not after a Tab away)
  const step = (panel: string, s: MoveStep, keep = true) => {
    const section = findPanel(sections, panel)?.section ?? 0
    if (s.said) setSaid(sayStep(t, s.said.what, titleOf(panel), s.said.at))
    setHeld(s.held)
    if (s.held) setLive({ section, items: s.items })
    else {
      if (keep) refocus.current = panel
      if (s.said?.what !== 'cancelled') commit(section, s.items)
      setLive(null)
    }
  }

  // the focus stays on the held panel's move button as the box moves among the others, and after it is put down,
  // when the boxes take their new order
  useEffect(() => {
    const panel = held?.panel ?? refocus.current
    if (!panel) return
    const button = handles.current.get(panel)
    if (button && document.activeElement !== button) button.focus()
    if (!held) refocus.current = null
  }, [held, live, layout])

  const onKey = (panel: string, e: KeyboardEvent<HTMLButtonElement>) => {
    // Space and Enter reach the button as a click (below), as they do from a screen reader
    if (e.key === ' ' || e.key === 'Enter') return
    const section = findPanel(sections, panel)?.section ?? 0
    const s = moveKey(held, held?.panel === panel ? itemsOf(section) : sections[section].items, panel, e.key, e.shiftKey)
    if (!s.handled) return
    e.preventDefault()
    e.stopPropagation()
    step(panel, s)
  }

  // a click from the keyboard or a screen reader (no pointer: detail 0) picks the panel up or puts it down
  const onClick = (panel: string, e: MouseEvent<HTMLButtonElement>) => {
    if (e.detail !== 0) return
    const section = findPanel(sections, panel)?.section ?? 0
    step(panel, moveKey(held, held?.panel === panel ? itemsOf(section) : sections[section].items, panel, ' ', false))
  }

  const onBlur = (panel: string) => {
    if (held?.panel !== panel) return
    const section = findPanel(sections, panel)?.section ?? 0
    step(panel, letGo(held, itemsOf(section)), false)
  }

  // ---- the pointer ----
  const startDrag = (panel: string, mode: 'move' | 'resize', e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || held) return
    const at = findPanel(sections, panel)
    const grid = at ? grids.current.get(at.section) : undefined
    if (!at || !grid) return
    e.preventDefault()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    const start = sections[at.section].items
    drag.current = { panel, section: at.section, mode, startX: e.clientX, startY: e.clientY, start, items: start, metrics: gridMetrics(grid.clientWidth), moved: false }
    setDragging(panel)
  }
  const moveDrag = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d) return
    const delta = cellDelta(e.clientX - d.startX, e.clientY - d.startY, d.metrics)
    const start = d.start.find((i) => i.panel === d.panel)
    if (!start) return
    if (delta.dx !== 0 || delta.dy !== 0) d.moved = true
    d.items = place(d.start, d.panel, dragTarget(start, d.mode, delta))
    setLive({ section: d.section, items: d.items })
  }
  const endDrag = (keep: boolean) => {
    const d = drag.current
    if (!d) return
    drag.current = null
    setDragging(null)
    setLive(null)
    if (!d.moved) return
    if (keep) commit(d.section, d.items)
    const at = (keep ? d.items : d.start).find((i) => i.panel === d.panel)
    if (at) setSaid(sayStep(t, keep ? 'dropped' : 'cancelled', titleOf(d.panel), at))
  }
  // Escape during a pointer drag puts the panel back
  useEffect(() => {
    const onEsc = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && drag.current) {
        e.stopPropagation()
        endDrag(false)
      }
    }
    window.addEventListener('keydown', onEsc, true)
    return () => window.removeEventListener('keydown', onEsc, true)
  })

  // a folded row's panels are not read (as in the view): its boxes are the plain name boxes, whatever the live edit draws
  const bodyOf = (s: EditSection) => (s.row?.collapsed ? undefined : renderBody)
  const shown = sections.map((s, i) => ({ s, i })).filter(({ s, i }) => s.row || i === 0)
  return (
    <div className="flex flex-col gap-3" data-testid="layout-editor">
      <p id={hintId} className="text-xs text-slate-400">{t('dashboards.edit.move.hint')}</p>
      <p role="status" aria-live="polite" className="sr-only" data-testid="layout-said">{said}</p>
      {shown.map(({ s, i }) => (
        <SectionGrid
          key={i}
          index={i}
          section={s}
          items={bodyOf(s) ? s.items : itemsOf(i)}
          ghosts={bodyOf(s) && live && live.section === i ? ghostsOf(s.items, live.items) : []}
          renderBody={bodyOf(s)}
          onFill={(panel) => tidy(panel, fillRow)}
          onMatch={(panel) => tidy(panel, matchHeight)}
          order={s.items.map((x) => x.panel)}
          hideWhenEmpty={i === 0 && sections.length > 1}
          panels={panels}
          held={held?.panel}
          dragging={dragging ?? undefined}
          hintId={hintId}
          gridRef={(el) => { if (el) grids.current.set(i, el); else grids.current.delete(i) }}
          handleRef={(panel, el) => { if (el) handles.current.set(panel, el); else handles.current.delete(panel) }}
          onKey={onKey}
          onClick={onClick}
          onBlur={onBlur}
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onPointerUp={() => endDrag(true)}
          onPointerCancel={() => endDrag(false)}
          onEdit={onEdit}
          onDuplicate={onDuplicate}
          onDelete={onDelete}
        />
      ))}
    </div>
  )
}

interface SectionGridProps {
  index: number
  section: EditSection
  items: EditItem[]
  // the places the held or dragged panels ask for, drawn as outlines (the live edit)
  ghosts: EditItem[]
  renderBody?: (panel: string) => ReactNode
  onFill: (panel: string) => void
  onMatch: (panel: string) => void
  // the boxes' order in the page: the section's as saved, so a held or dragged box moves on the grid and not among the
  // page's elements (a focused element moved in the page can lose the focus)
  order: string[]
  hideWhenEmpty: boolean
  panels: LayoutEditorProps['panels']
  held?: string
  dragging?: string
  hintId: string
  gridRef: (el: HTMLDivElement | null) => void
  handleRef: (panel: string, el: HTMLButtonElement | null) => void
  onKey: (panel: string, e: KeyboardEvent<HTMLButtonElement>) => void
  onClick: (panel: string, e: MouseEvent<HTMLButtonElement>) => void
  onBlur: (panel: string) => void
  onPointerDown: (panel: string, mode: 'move' | 'resize', e: PointerEvent<HTMLElement>) => void
  onPointerMove: (e: PointerEvent<HTMLElement>) => void
  onPointerUp: () => void
  onPointerCancel: () => void
  onEdit: (panel: string) => void
  onDuplicate: (panel: string) => void
  onDelete: (panel: string) => void
}

function SectionGrid(p: SectionGridProps) {
  const { t } = useTranslation()
  if (p.hideWhenEmpty && p.items.length === 0) return null
  const at = new Map(p.items.map((i) => [i.panel, i]))
  const sorted = p.order.flatMap((panel) => at.get(panel) ?? [])
  const title = p.section.row ? p.section.row.title || t('dashboards.view.row') : undefined
  return (
    <section aria-label={title ?? t('dashboards.edit.layout.top')} className="flex flex-col gap-2" data-testid="layout-section" data-section={p.index}>
      {title !== undefined && (
        <h3 className="text-sm font-medium text-ink">
          {title}
          {p.section.row?.collapsed && <span className="ml-2 text-xs font-normal text-slate-400">{t('dashboards.edit.layout.folded')}</span>}
        </h3>
      )}
      {sorted.length === 0 && <p className="text-xs text-slate-400">{t('dashboards.edit.layout.emptyRow')}</p>}
      <div ref={p.gridRef} className="grid grid-cols-24 gap-2 [grid-auto-rows:30px]" data-testid="layout-grid">
        {sorted.map((item) => {
          const panel = p.panels[item.panel]
          const name = panel?.title || item.panel
          const held = p.held === item.panel
          const active = held || p.dragging === item.panel
          if (p.renderBody) {
            return (
              <div
                key={item.panel}
                className={`group/box @container relative min-w-0 rounded-xl ${active ? 'dash-edit-held outline-2 outline-offset-2 outline-dashed outline-primary-400' : ''}`}
                style={{ gridColumn: `${item.x + 1} / span ${item.w}`, gridRow: `${item.y + 1} / span ${item.h}` } as CSSProperties}
                data-testid="layout-box"
                data-panel={item.panel}
                data-place={`${item.x},${item.y},${item.w},${item.h}`}
              >
                {p.renderBody(item.panel)}
                {/* the tools sit over the panel's own header, whole (its title line is 38px: 6px above, 32px of line), so the title shows once, on the bar; the panel under them is read as it is, while it is held, dragged or resized only an outline moves */}
                <div className="absolute inset-x-0 top-0 z-10 flex h-[38px] items-center gap-1 rounded-t-xl border-b border-control bg-slate-800 px-1.5 shadow-md">
                  <button
                    ref={(el) => p.handleRef(item.panel, el)}
                    type="button"
                    aria-label={t('dashboards.edit.move.button', { title: name })}
                    aria-pressed={held}
                    aria-describedby={p.hintId}
                    className={`${iconButtonClass} cursor-grab touch-none active:cursor-grabbing aria-pressed:bg-slate-700 aria-pressed:text-ink`}
                    onKeyDown={(e) => p.onKey(item.panel, e)}
                    onClick={(e) => p.onClick(item.panel, e)}
                    onBlur={() => p.onBlur(item.panel)}
                    onPointerDown={(e) => p.onPointerDown(item.panel, 'move', e)}
                    onPointerMove={p.onPointerMove}
                    onPointerUp={p.onPointerUp}
                    onPointerCancel={p.onPointerCancel}
                    data-testid="layout-move"
                  >
                    <GripVertical aria-hidden className="h-4 w-4" />
                  </button>
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink" title={name}>{name}</span>
                  <button type="button" className={iconButtonClass} aria-label={t('dashboards.edit.panel.edit', { title: name })} onClick={() => p.onEdit(item.panel)} data-testid="layout-edit">
                    <Pencil aria-hidden className="h-3.5 w-3.5" />
                  </button>
                  {/* in a narrow panel the other tools drop to a strip under the bar, shown while the panel is hovered or holds focus, so the title keeps its room */}
                  <div className="contents @max-[16rem]:absolute @max-[16rem]:inset-x-0 @max-[16rem]:top-[38px] @max-[16rem]:flex @max-[16rem]:items-center @max-[16rem]:justify-end @max-[16rem]:gap-1 @max-[16rem]:rounded-b-lg @max-[16rem]:border-b @max-[16rem]:border-control @max-[16rem]:bg-slate-800 @max-[16rem]:px-1.5 @max-[16rem]:py-0.5 @max-[16rem]:opacity-0 @max-[16rem]:shadow-md @max-[16rem]:group-hover/box:opacity-100 @max-[16rem]:group-focus-within/box:opacity-100 @max-[16rem]:[@media(hover:none)]:opacity-100" data-testid="layout-more-tools">
                    <button type="button" className={iconButtonClass} aria-label={t('dashboards.edit.live.fillRow', { title: name })} title={t('dashboards.edit.live.fillRowTip')} onClick={() => p.onFill(item.panel)} data-testid="layout-fill-row">
                      <Columns3 aria-hidden className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" className={iconButtonClass} aria-label={t('dashboards.edit.live.matchHeight', { title: name })} title={t('dashboards.edit.live.matchHeightTip')} onClick={() => p.onMatch(item.panel)} data-testid="layout-match-height">
                      <ArrowUpDown aria-hidden className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" className={iconButtonClass} aria-label={t('dashboards.edit.panel.duplicate', { title: name })} onClick={() => p.onDuplicate(item.panel)} data-testid="layout-duplicate">
                      <Copy aria-hidden className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" className={iconButtonClass} aria-label={t('dashboards.edit.panel.delete', { title: name })} onClick={() => p.onDelete(item.panel)} data-testid="layout-delete">
                      <Trash2 aria-hidden className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div
                  aria-hidden
                  className="dash-edit-resize absolute bottom-0 right-0 z-10 h-4 w-4 cursor-se-resize touch-none border-b-2 border-r-2 border-slate-400"
                  onPointerDown={(e) => p.onPointerDown(item.panel, 'resize', e)}
                  onPointerMove={p.onPointerMove}
                  onPointerUp={p.onPointerUp}
                  onPointerCancel={p.onPointerCancel}
                  data-testid="layout-resize"
                />
              </div>
            )
          }
          return (
            <div
              key={item.panel}
              className={`relative flex min-w-0 flex-col overflow-hidden rounded-xl border bg-slate-800 ${active ? 'dash-edit-held border-primary-400 outline-2 outline-offset-2 outline-dashed outline-primary-400' : 'border-hairline'}`}
              style={{ gridColumn: `${item.x + 1} / span ${item.w}`, gridRow: `${item.y + 1} / span ${item.h}` } as CSSProperties}
              data-testid="layout-box"
              data-panel={item.panel}
              data-place={`${item.x},${item.y},${item.w},${item.h}`}
            >
              <div className="flex min-h-8 items-center gap-1 px-1.5 pt-1">
                <button
                  ref={(el) => p.handleRef(item.panel, el)}
                  type="button"
                  aria-label={t('dashboards.edit.move.button', { title: name })}
                  aria-pressed={held}
                  aria-describedby={p.hintId}
                  className={`${iconButtonClass} cursor-grab touch-none active:cursor-grabbing aria-pressed:bg-slate-700 aria-pressed:text-ink`}
                  onKeyDown={(e) => p.onKey(item.panel, e)}
                  onClick={(e) => p.onClick(item.panel, e)}
                  onBlur={() => p.onBlur(item.panel)}
                  onPointerDown={(e) => p.onPointerDown(item.panel, 'move', e)}
                  onPointerMove={p.onPointerMove}
                  onPointerUp={p.onPointerUp}
                  onPointerCancel={p.onPointerCancel}
                  data-testid="layout-move"
                >
                  <GripVertical aria-hidden className="h-4 w-4" />
                </button>
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink" title={name}>{name}</span>
                <button type="button" className={iconButtonClass} aria-label={t('dashboards.edit.panel.edit', { title: name })} onClick={() => p.onEdit(item.panel)} data-testid="layout-edit">
                  <Pencil aria-hidden className="h-3.5 w-3.5" />
                </button>
                <button type="button" className={iconButtonClass} aria-label={t('dashboards.edit.panel.duplicate', { title: name })} onClick={() => p.onDuplicate(item.panel)} data-testid="layout-duplicate">
                  <Copy aria-hidden className="h-3.5 w-3.5" />
                </button>
                <button type="button" className={iconButtonClass} aria-label={t('dashboards.edit.panel.delete', { title: name })} onClick={() => p.onDelete(item.panel)} data-testid="layout-delete">
                  <Trash2 aria-hidden className="h-3.5 w-3.5" />
                </button>
              </div>
              <p className="truncate px-2.5 text-xs text-slate-400">
                {panel?.kind ?? '-'} · {t('dashboards.edit.layout.size', { col: item.x + 1, line: item.y + 1, w: item.w, h: item.h })}
              </p>
              {held && <p className="px-2.5 text-xs font-medium text-primary-400">{t('dashboards.edit.move.holding')}</p>}
              {/* the pointer's resize corner; the keyboard resizes with Shift and the arrows on the move button */}
              <div
                aria-hidden
                className="dash-edit-resize absolute bottom-0 right-0 h-4 w-4 cursor-se-resize touch-none border-b-2 border-r-2 border-slate-500"
                onPointerDown={(e) => p.onPointerDown(item.panel, 'resize', e)}
                onPointerMove={p.onPointerMove}
                onPointerUp={p.onPointerUp}
                onPointerCancel={p.onPointerCancel}
                data-testid="layout-resize"
              />
            </div>
          )
        })}
        {p.ghosts.map((g) => (
          <div
            key={`ghost-${g.panel}`}
            aria-hidden
            className={`dash-edit-ghost pointer-events-none z-20 rounded-xl border-2 border-dashed ${g.panel === p.dragging || g.panel === p.held ? 'border-primary-400 bg-primary-400/15' : 'border-slate-400'}`}
            style={{ gridColumn: `${g.x + 1} / span ${g.w}`, gridRow: `${g.y + 1} / span ${g.h}` } as CSSProperties}
            data-testid="layout-ghost"
            data-panel={g.panel}
            data-place={`${g.x},${g.y},${g.w},${g.h}`}
          />
        ))}
      </div>
    </section>
  )
}
