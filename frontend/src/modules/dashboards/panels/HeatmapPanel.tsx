import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { tokenColor } from '../format'
import { formatTime } from '../zoneTime'
import { fieldFor, optionsOf, type PanelProps } from './common'
import { axisChars } from './axisFit'
import { heatAxisOf, heatColorOf, heatLegendOf, heatmapGrid, heatPaint, heatStrength, heatTickRows, heatTipOf, selectionFromText, selectionText, tipModeOf } from './distribution'
import { HeatmapCells } from './HeatmapCells'
import { CELL, heatFormatters, opacityOf } from './heatCellLook'
import HeatmapSelectBar from './HeatmapSelectBar'
import HeatmapTooltip from './HeatmapTooltip'
import { fractionOf, secOf, useSharedCursor } from './useSharedCursor'
import { cellKey, columnCentre, columnMiddleSec, columnOfSec, dragEnd, rowAt, rowFloor, snapToColumn, selectionBox, selectionOf, tickTop, type CellAt, type DragPoint, type HeatSelection } from './heatmapSelect'
import { seriesLinkRow } from './dataLinks'
import { stepOfTimes } from './valueNav'
import { useClickMenu } from './useClickMenu'
import WithValueLinks from './WithValueLinks'
import { NO_VALUE_LINKS, type ItemsFor } from './valueItems'

const TICKS = 5

// A heatmap panel: a column a moment, a row a bucket (Prometheus `le` series turned from running totals into counts, or
// one row a series), a cell's strength its count on Grafana's colour scale (exponential 0.5 unless color.scale says
// linear; color.steps, min, max, reverse). One colour (the series token, or the panel's fixed one) at more opacity for
// more, so it reads in all four colour modes from the tokens alone; the numbers are in each cell's title and in the
// line under the picture. Row text takes yAxis.unit and the cell values cellValues.unit, else the field's.
export default function HeatmapPanel(props: PanelProps) {
  // the grants the value menu needs are read only where the dashboard gave the panel its environment
  if (!props.rowEnv || !props.cluster) return <HeatmapBody {...props} itemsFor={NO_VALUE_LINKS} />
  return <WithValueLinks rowEnv={props.rowEnv} cluster={props.cluster}>{(itemsFor) => <HeatmapBody {...props} itemsFor={itemsFor} />}</WithValueLinks>
}

function HeatmapBody({ panel, result, fromMs, toMs, syncKey, cluster, openTrace, onZoom, area, rowEnv, itemsFor }: PanelProps & { itemsFor: ItemsFor }) {
  const { t } = useTranslation()
  const click = useClickMenu('heatmap-cell-menu')
  // a dragged area (heatmapSelect.ts); nothing is read until one is chosen
  const [drag, setDrag] = useState<{ from: DragPoint; to: DragPoint } | null>(null)
  // where the view keeps no address state for the panel, the area is held here
  const [chosen, setChosen] = useState<HeatSelection | null>(null)
  // the cell under the pointer, for the tooltip that draws more than a title (tooltip.yHistogram, tooltip.showColorScale)
  const [hover, setHover] = useState<{ c: number; r: number; x: number; flip: boolean; y: number } | null>(null)
  // the cell the keys stand on, and where an area chosen with Shift began
  const [keys, setKeys] = useState<{ at: CellAt; from: CellAt } | null>(null)
  // what the keys last said: written at a key press only, so a refresh of the answer speaks nothing
  const [said, setSaid] = useState('')
  // the area Shift with the arrows is choosing: written to the address once, when Shift is let go or the focus leaves
  const [pending, setPending] = useState<HeatSelection | null>(null)
  const [keyFocus, setKeyFocus] = useState(false)
  const areaRef = useRef<HTMLDivElement>(null)
  // the cell stays while its menu is open; when the menu closes and the focus did not come back, it goes
  const menuUp = !!click.menu
  useEffect(() => {
    if (!menuUp && areaRef.current && document.activeElement !== areaRef.current) setKeys(null)
  }, [menuUp])
  // worked out again only when the panel or its answer changes, not at each pointer move
  const grid = useMemo(() => heatmapGrid(panel, result.frames, result.moreSeries > 0), [panel, result.frames, result.moreSeries])
  // the cursor the dashboard's graphs share (cursorSync): theirs shows as a line over the column of that time, ours moves theirs
  const shared = useSharedCursor(syncKey, fromMs, toMs, snapToColumn(grid.times, fromMs, toMs))
  if (result.frames.length === 0) return null
  const o = optionsOf(panel)
  const field = fieldFor(panel, result.frames[0], 0)
  const color = heatColorOf(panel)
  const axis = heatAxisOf(panel)
  const tipMode = tipModeOf(panel)
  const tipExtra = heatTipOf(panel)
  // the box with the histogram and the colour scale is the single tooltip's (Grafana shows them in that mode only)
  const richTip = tipMode === 'single' && (tipExtra.yHistogram || tipExtra.colorScale)
  const gap = Math.min(4, Math.max(0, Number(o.cellGap ?? 1)))
  const cols = grid.times.length
  const rows = grid.rows.length
  const yAxis = (o.yAxis ?? {}) as { unit?: unknown; decimals?: unknown }
  const cellValues = (o.cellValues ?? {}) as { unit?: unknown; decimals?: unknown }
  const rowUnit = typeof yAxis.unit === 'string' ? yAxis.unit : field.unit
  const rowDecimals = typeof yAxis.decimals === 'number' ? yAxis.decimals : field.decimals
  const cellUnit = typeof cellValues.unit === 'string' ? cellValues.unit : field.unit
  const cellDecimals = typeof cellValues.decimals === 'number' ? cellValues.decimals : field.decimals
  const { cellText, rowLabel } = heatFormatters(grid, { rowUnit, rowDecimals, cellUnit, cellDecimals, at: field })
  const spans = grid.spans && grid.spans.length === rows ? grid.spans : undefined
  const H = rows * CELL
  const pointOf = (e: PointerEvent<HTMLDivElement>): DragPoint => {
    const r = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - r.left
    const y = e.clientY - r.top
    return { x, y, fx: r.width > 0 ? x / r.width : 0, fy: r.height > 0 ? y / r.height : 0 }
  }
  // a click (no drag) on a drawn cell lists what the cell's own series names; a cell that joins series or counts raw values has no series, and opens nothing
  const openCell = (e: { clientX: number; clientY: number }, p: DragPoint) => {
    const c = Math.min(cols - 1, Math.max(0, Math.floor(p.fx * cols)))
    const r = rowAt(p.fy, rows, spans)
    const v = grid.cells[r]?.[c]
    const labels = grid.rows[r]?.labels
    if (!labels || v === null || v === undefined || v <= 0 || grid.max <= 0) return
    const links = rowEnv ? panel.fieldDefaults?.links : undefined
    click.show(e, () => itemsFor(seriesLinkRow(grid.rows[r].label, labels, cellText(v), v, grid.times[c] * 1000, stepOfTimes(grid.times)), labels, links), `${rowLabel(r)} · ${formatTime(grid.times[c] * 1000)} · ${cellText(v)}`)
  }
  const boxStyle = (s: HeatSelection) => {
    const b = selectionBox(s, cols, rows, spans)
    return { left: `${b.left}%`, top: `${b.top}%`, width: `${b.width}%`, height: `${b.height}%` }
  }
  // the chosen area is the address's (hm.<panel name>), read at each draw so a step back, a link or another write shows through; an area chosen on an earlier answer that this grid no longer holds is not kept
  const picked = area ? selectionFromText(area.value, grid.times, rows) : chosen
  const sel = picked && picked.c1 < cols && picked.r1 < rows ? picked : null
  const choose = (next: HeatSelection | null) => {
    if (area) area.set(next ? selectionText(next, grid.times) : null)
    else setChosen(next)
  }
  // the same cell menu and area without a pointer: the arrows move a cell (the first press shows it, at the latest moment's
  // lowest row), Enter or Space opens its menu, Shift with an arrow chooses the area from where Shift was first held
  const here = keys && { c: Math.min(keys.at.c, cols - 1), r: Math.min(keys.at.r, rows - 1) }
  const onKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    // a key from the cell's menu or the bar comes through React's tree too
    if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return
    if (e.key === 'Escape') {
      if (!sel && !here && !pending) return
      e.preventDefault()
      e.stopPropagation()
      choose(null)
      setPending(null)
      setKeys(null)
      return
    }
    const open = e.key === 'Enter' || e.key === ' '
    const start = here ?? { c: cols - 1, r: 0 }
    const moved = open ? start : cellKey(e.key, start, cols, rows)
    if (!moved) return
    e.preventDefault()
    e.stopPropagation()
    const at = here ? moved : start
    // a plain move starts a new area here; Shift and Enter keep where it began
    const from = open || e.shiftKey ? keys?.from ?? at : at
    setKeys({ at, from })
    const value = grid.cells[at.r]?.[at.c]
    setSaid(`${rowLabel(at.r)} · ${formatTime(grid.times[at.c] * 1000)} · ${value === null || value === undefined ? '-' : cellText(value)}`)
    if (!open) {
      if (e.shiftKey) setPending({ c0: Math.min(from.c, at.c), c1: Math.max(from.c, at.c), r0: Math.min(from.r, at.r), r1: Math.max(from.r, at.r) })
      return
    }
    if (!here) return
    const box = e.currentTarget.getBoundingClientRect()
    const fx = (at.c + 0.5) / cols
    const fy = 1 - (rowFloor(at.r, rows, spans) + rowFloor(at.r + 1, rows, spans)) / 2
    openCell({ clientX: box.left + fx * box.width, clientY: box.top + fy * box.height, currentTarget: e.currentTarget } as unknown as PointerEvent, { fx, fy, x: fx * box.width, y: fy * box.height })
  }
  const commit = () => {
    if (!pending) return
    choose(pending)
    setPending(null)
  }
  // the column the other graphs' cursor is over (state held as the column, so a move inside one column draws nothing again)
  const sharedAt = shared.frac === null ? null : columnOfSec(grid.times, secOf(shared.frac, fromMs, toMs))
  const sharedCol = sharedAt !== null && sharedAt < cols ? sharedAt : null
  const shown = drag ? selectionOf(drag.from, drag.to, cols, rows, spans) : pending ?? sel
  const legend = heatLegendOf(panel)
  const showLegend = legend.show && grid.max > 0
  const legendRight = legend.placement === 'right'
  const ticks = heatTickRows(grid.rows, axis, TICKS)
  // a scheme of several hues changes colour along the scale, so it is read at more places
  const stops = ((color.ramp?.length ?? 1) > 1 ? [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1] : [0, 0.25, 0.5, 0.75, 1]).map((x) => {
    const lo = color.min ?? 0
    const hi = color.max ?? grid.max
    const paint = heatPaint(color, field.token, heatStrength(lo + (hi - lo) * x, grid.max, color))
    return `color-mix(in srgb, ${tokenColor(paint.token)} ${Math.round(opacityOf(paint.strength) * 100)}%, transparent) ${x * 100}%`
  })
  // the y axis' own place (yAxis.axisPlacement), width and title; the tooltip's size
  const written = (o.yAxis ?? {}) as { axisPlacement?: unknown; axisWidth?: unknown; axisLabel?: unknown }
  const axisRight = written.axisPlacement === 'right'
  const axisShown = written.axisPlacement !== 'hidden'
  const axisWidth = typeof written.axisWidth === 'number' && written.axisWidth > 0 ? Math.min(1000, written.axisWidth) : null
  const axisTitle = axisShown && typeof written.axisLabel === 'string' ? written.axisLabel : ''
  const tipSize = (o.tooltip ?? {}) as { maxWidth?: unknown; maxHeight?: unknown }
  const px = (v: unknown) => (typeof v === 'number' && v > 0 ? v : undefined)
  // legend.placement right stands the bar beside the picture (its width = thickness), bottom keeps it under (its width = length)
  const legendBar = (
    <span className={legendRight ? 'flex h-full flex-col items-center justify-between gap-1' : 'flex items-center gap-1'} aria-hidden data-testid="heatmap-legend" data-placement={legend.placement}>
      {legendRight ? cellText(color.max ?? grid.max) : cellText(color.min ?? 0)}
      <span className={legendRight ? 'min-h-0 flex-1 rounded-sm' : 'h-2 rounded-sm'} style={{ width: legend.width ?? (legendRight ? 12 : 64), background: `linear-gradient(to ${legendRight ? 'top' : 'right'}, ${stops.join(', ')})` }} />
      {legendRight ? cellText(color.min ?? 0) : cellText(color.max ?? grid.max)}
    </span>
  )
  const notes = [
    t('dashboards.chart.heatmapParts', { rows }),
    ...(grid.turned ? [t('dashboards.chart.heatmapLe')] : []),
    ...(grid.folded ? [t('dashboards.chart.heatmapFolded')] : []),
    ...grid.notes.map((n) => t(`dashboards.chart.heatNote.${n}`)),
  ]
  const tickColumn = axisWidth ? `${axisWidth}px` : `min(${axisChars(ticks.map(rowLabel))}ch, 40%)`
  const titleBox = axisTitle ? <span className="self-center truncate text-xs text-fg-neutral-muted [writing-mode:vertical-rl] rotate-180" title={axisTitle} data-testid="heatmap-axis-title">{axisTitle}</span> : null
  const tickBox = axisShown ? (
        <div className={`relative ${axisRight ? 'text-left' : 'text-right'} text-xs text-fg-neutral-muted tabular-nums`} aria-hidden data-testid="heatmap-ticks">
          {ticks.map((r) => (
            <span key={r} className="absolute left-0 right-0 -translate-y-1/2 truncate" title={rowLabel(r)} style={{ top: `${tickTop(r, rows, spans) * 100}%` }}>{rowLabel(r)}</span>
          ))}
        </div>
  ) : null
  const apart = grid.notes.find((n) => n === 'leDiffer' || n === 'leCapped')
  if (apart) return <p className="text-xs text-fg-neutral-muted" data-testid="heatmap-le-differ">{t(`dashboards.chart.heatNote.${apart}`)}</p>
  return (
    <div className="flex h-full min-h-0 flex-col gap-1" data-testid="heatmap-panel" data-rows={rows} data-cols={cols} data-from-le={grid.fromLe ? 'true' : 'false'}>
      <div className="grid min-h-0 flex-1 gap-1" style={{ gridTemplateColumns: [axisTitle && !axisRight ? 'auto' : '', axisShown && !axisRight ? tickColumn : '', '1fr', axisShown && axisRight ? tickColumn : '', axisTitle && axisRight ? 'auto' : '', showLegend && legendRight ? 'auto' : ''].filter(Boolean).join(' ') }} data-testid="heatmap-body">
        {!axisRight && titleBox}
        {!axisRight && tickBox}
        <div
          ref={areaRef}
          className="relative h-full w-full rounded-sm focus-visible:outline-2 focus-visible:outline-(--ui-focus)"
          role={cluster ? 'group' : undefined}
          tabIndex={cluster ? 0 : undefined}
          aria-label={cluster ? t('dashboards.chart.heatmapKeys') : undefined}
          onKeyDown={cluster ? onKeys : undefined}
          onKeyUp={cluster ? (e) => { if (e.key === 'Shift') commit() } : undefined}
          onFocus={cluster ? (e) => setKeyFocus(!!e.currentTarget.matches?.(':focus-visible')) : undefined}
          onBlur={cluster ? (e) => {
            setKeyFocus(false)
            commit()
            if (!(e.relatedTarget as Element | null)?.closest?.('[role="menu"]')) setKeys(null)
          } : undefined}
          onPointerDown={cluster ? (e) => { setKeys(null); setPending(null); e.currentTarget.setPointerCapture?.(e.pointerId); const p = pointOf(e); setDrag({ from: p, to: p }) } : undefined}
          onPointerMove={(e) => {
            if (cluster && drag) { setDrag({ from: drag.from, to: pointOf(e) }); return }
            const p = pointOf(e)
            const c = Math.min(cols - 1, Math.max(0, Math.floor(p.fx * cols)))
            if (richTip) setHover({ c, r: rowAt(p.fy, rows, spans), x: p.x, y: p.y, flip: p.fx > 0.55 })
            // the other graphs' cursor goes to this column's time; a pointer held down is a drag, which moves no one's cursor
            if (e.buttons === 0) shared.publish(fractionOf(columnMiddleSec(grid.times, c), fromMs, toMs))
          }}
          onPointerLeave={() => { if (richTip) setHover(null); shared.publish(null) }}
          onPointerUp={cluster ? (e) => {
            if (!drag) return
            const p = pointOf(e)
            const dragged = selectionOf(drag.from, p, cols, rows, spans)
            setDrag(null)
            // a drag zooms the dashboard to the dragged time, as on the other time panels (the view takes the area out of the address in the same write); with Shift it chooses the area
            const end = dragEnd(dragged, e.shiftKey, !!onZoom, grid.times, fromMs, toMs)
            if (end.kind === 'zoom') { setChosen(null); onZoom?.(end.range.fromMs, end.range.toMs); return }
            choose(dragged)
            if (end.kind === 'click' && e.button === 0) openCell(e, p)
          } : undefined}
          onPointerCancel={cluster ? () => setDrag(null) : undefined}
          data-testid="heatmap-area"
        >
        <svg viewBox={`0 0 ${cols * CELL} ${H}`} preserveAspectRatio="none" className="h-full w-full" role="img" aria-label={t('dashboards.chart.heatmap', { rows, cols, from: formatTime(fromMs), to: formatTime(toMs) })}>
          <HeatmapCells grid={grid} color={color} hideLE={axis.hideLE} hideGE={axis.hideGE} gap={gap} token={field.token} tipMode={tipMode} richTip={richTip} rowUnit={rowUnit} rowDecimals={rowDecimals} cellUnit={cellUnit} cellDecimals={cellDecimals} at={field} />
        </svg>
        {richTip && hover && !drag && (
          <HeatmapTooltip at={hover} grid={grid} yHistogram={tipExtra.yHistogram} colorScale={tipExtra.colorScale} lo={color.min ?? 0} hi={color.max ?? grid.max} token={heatPaint(color, field.token, 1).token} stops={stops} rowLabel={rowLabel} cellText={cellText} maxWidth={px(tipSize.maxWidth)} maxHeight={px(tipSize.maxHeight)} />
        )}
        {sharedCol !== null && <span aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-bg-neutral-solid" style={{ left: `${columnCentre(sharedCol, cols) * 100}%` }} data-testid="heatmap-shared-cursor" />}
        {shown && <div className="pointer-events-none absolute border border-fg-brand bg-fg-brand/10" style={boxStyle(shown)} data-testid="heatmap-selection" />}
        {here && <div aria-hidden className="pointer-events-none absolute border-2 border-fg-neutral" style={boxStyle({ c0: here.c, c1: here.c, r0: here.r, r1: here.r })} data-testid="heatmap-cursor" />}
        <span className="sr-only" role="status" data-testid="heatmap-said">{here ? said : ''}</span>
        </div>
        {axisRight && tickBox}
        {axisRight && titleBox}
        {showLegend && legendRight && legendBar}
      </div>
      <div className="flex items-center justify-between gap-2 text-xs text-fg-neutral-muted">
        <span>{cols > 0 ? formatTime(grid.times[0] * 1000) : ''}</span>
        {showLegend && !legendRight && legendBar}
        <span>{cols > 0 ? formatTime(grid.times[cols - 1] * 1000) : ''}</span>
      </div>
      {sel && cluster && (
        <HeatmapSelectBar panel={panel} cluster={cluster} grid={grid} frames={result.frames} unit={rowUnit} selection={sel} fromMs={fromMs} toMs={toMs} openTrace={openTrace} onZoom={onZoom} onClose={() => { choose(null); areaRef.current?.focus() }} />
      )}
      {click.menu}
      <p className="text-xs text-fg-neutral-muted" data-testid="heatmap-summary">{notes.join(' ')}</p>
      {keyFocus && <p aria-hidden className="text-xs text-fg-neutral-muted" data-testid="heatmap-key-hint">{t('dashboards.chart.heatmapKeys')}</p>}
    </div>
  )
}
