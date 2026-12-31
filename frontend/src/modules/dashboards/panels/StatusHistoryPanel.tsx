import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { tokenColor } from '../format'
import { formatTime } from '../zoneTime'
import type { PanelProps } from './common'
import { allAt, CELL_PX, FILL_MAX, MAX_CELLS, MAX_WIDTH_CELLS, cellCount, lookOf, stateCells, stateFill, titleOnEnter } from './states'
import StateLegend from './StateLegend'
import { RowPager } from '@/components/ui/TablePagination'
import { usePaged } from './usePaged'
import { rowMinPx } from './axisFit'
import { useRowsRoom } from './useRowsRoom'
import { seriesLinkRow } from './dataLinks'
import { useClickMenu } from './useClickMenu'
import { ValueMenuButton } from './ValueMenu'
import WithValueLinks from './WithValueLinks'
import { itemCount, NO_VALUE_LINKS, type ItemsFor } from './valueItems'
import { useTimeAxisPointer } from './useTimeAxisPointer'
import DragBand from './DragBand'
import AnnotationTicks from './AnnotationTicks'

// A status history panel: one row a series cut into the same equal cells of the range for every row, each cell the worst
// state read inside it. A cell no sample reached is left open. Cells are a grid, so the panel needs no measuring.
export default function StatusHistoryPanel(props: PanelProps) {
  // the grants the value menus need are read only where the dashboard gave the panel its environment
  if (!props.rowEnv || !props.cluster) return <StatusHistoryBody {...props} itemsFor={NO_VALUE_LINKS} />
  return <WithValueLinks rowEnv={props.rowEnv} cluster={props.cluster}>{(itemsFor) => <StatusHistoryBody {...props} itemsFor={itemsFor} />}</WithValueLinks>
}

function StatusHistoryBody({ panel, result, fromMs, toMs, rowEnv, itemsFor, syncKey, onZoom, annotations }: PanelProps & { itemsFor: ItemsFor }) {
  const { t } = useTranslation()
  const links = rowEnv ? panel.fieldDefaults?.links : undefined
  const click = useClickMenu('history-cell-menu')
  const look = lookOf(panel)
  const room = useRowsRoom<HTMLUListElement>()
  // the track is the list less the fifth the names take; unmeasured, the cells are as without the switch
  const most = look.cellsByWidth && room.width ? Math.min(MAX_WIDTH_CELLS, Math.max(1, Math.floor((room.width * 0.8) / CELL_PX))) : MAX_CELLS
  const folded = look.cellsByWidth && cellCount(result.frames, fromMs, toMs, Infinity) > cellCount(result.frames, fromMs, toMs, most)
  const rows = useMemo(() => {
    const seen = new Map<string, number>()
    // every row has the same cells: the count comes from the panel's step, not from the row's own samples
    const n = cellCount(result.frames, fromMs, toMs, most)
    return result.frames.map((f, i) => stateCells(panel, f, i, fromMs, toMs, seen, n))
  }, [panel, result.frames, fromMs, toMs, most])
  const held = look.unpaged ? rows.slice(0, look.perPage) : rows
  const paged = usePaged(held, look.perPage)
  const rowMin = rowMinPx(room.height, paged.shown.length)
  const axis = useTimeAxisPointer({ syncKey, fromMs, toMs, onZoom })
  const legend = useMemo(() => {
    const m = new Map<string, { text: string; token?: string }>()
    for (const r of rows) for (const c of r.cells) if (c.token) m.set(`${c.text}|${c.token}`, c)
    return [...m.values()].slice(0, 12)
  }, [rows])
  return (
    <div className={`flex h-full min-h-0 gap-1.5 ${look.legendRight ? 'flex-row' : 'flex-col'}`} data-testid="status-history-panel" data-rows={rows.length}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1.5">
      <ul ref={room.ref} className="flex min-h-0 flex-1 flex-col gap-1 overflow-auto py-1 [overflow-anchor:none]" {...axis.handlers}>
        {paged.shown.map(({ field, labels, cells }, i) => {
          const last = [...cells].reverse().find((c) => c.token)
          const cellMs = (toMs - fromMs) / Math.max(1, cells.length)
          const itemsOf = (text: string, at?: number) => itemsFor(seriesLinkRow(field.name, labels, text, null, at === undefined ? undefined : fromMs + at * cellMs, undefined, at === undefined ? undefined : cellMs), labels, links)
          const rowItems = itemsOf(last?.text ?? '')
          const linked = itemCount(rowItems) > 0
          return (
            <li key={`${field.name}-${i}`} className="group/vrow grid min-w-0 flex-1 grid-cols-[minmax(0,20%)_1fr] items-stretch gap-2 text-xs" style={{ minHeight: rowMin, ...(look.nameWidth ? { gridTemplateColumns: `minmax(0,${look.nameWidth}px) 1fr` } : {}) }} data-testid="history-row" data-cells={cells.length}>
              <span className="flex min-w-0 items-center gap-1 self-center">
                <span className="min-w-0 truncate text-fg-neutral-muted" title={field.name}>{field.name}</span>
                <ValueMenuButton name={field.name} items={rowItems} testId="history-row-menu" />
              </span>
              <div className="relative grid min-w-0 gap-px" data-track style={{ gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` }} role="img" aria-label={t('dashboards.chart.historyRow', { name: field.name, count: cells.length, now: last?.text ?? '' })}>
                {cells.map((c, j) => (
                  <span key={`${look.tip}-${j}`} className="flex min-w-0 items-center justify-center">
                    {c.token && (
                      <span
                        className="flex w-full items-center justify-center overflow-hidden rounded-sm border border-solid text-fg-neutral forced-color-adjust-none"
                        {...(linked ? { onClick: (e: { clientX: number; clientY: number }) => click.show(e, () => itemsOf(c.text, j),`${field.name} · ${c.text}`), 'data-menu': 'cell' } : {})}
                        style={{ cursor: linked ? 'pointer' : undefined, width: `${look.colWidth * 100}%`, height: `${look.rowHeight * 100}%`, background: stateFill(c.token, look.fillOpacity), borderColor: tokenColor(c.token), borderWidth: look.lineWidth }}
                        title={look.tip === 'none' || look.tip === 'multi' ? undefined : t('dashboards.chart.spanTitle', { name: field.name, text: c.text, from: formatTime(fromMs + j * cellMs), to: formatTime(fromMs + (j + 1) * cellMs) })}
                        onMouseEnter={look.tip !== 'multi' ? undefined : titleOnEnter(() => `${formatTime(fromMs + j * cellMs)}\n${allAt(rows.map((r) => ({ name: r.field.name, text: r.cells[j]?.text ?? '' })), look.tipSort)}`)}
                        data-testid="history-cell"
                        data-token={c.token}
                        data-text={c.text}
                      >
                        {(look.show === 'always' ? cells.length <= 24 : look.show === 'auto' && cells.length <= 12) && <span className={look.fillOpacity > FILL_MAX ? 'truncate px-0.5 rounded-sm bg-bg-layer-default' : 'truncate px-0.5'}>{c.text}</span>}
                      </span>
                    )}
                  </span>
                ))}
                <AnnotationTicks marks={annotations} fromMs={fromMs} toMs={toMs} />
                {axis.frac !== null && <span aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-bg-neutral-solid" style={{ left: `${axis.frac * 100}%` }} data-testid="shared-cursor" />}
              </div>
            </li>
          )
        })}
      </ul>
      {click.menu}
      <DragBand selection={axis.selection} />
      {held.length < rows.length && <p className="shrink-0 text-xs text-fg-neutral-muted" role="status" data-testid="history-rows-left-out">{t('dashboards.chart.rowsLeftOut', { count: rows.length - held.length })}</p>}
      {folded && <p className="shrink-0 text-xs text-fg-neutral-muted" role="status" data-testid="history-folded">{t('dashboards.chart.cellsFolded')}</p>}
      <RowPager page={paged.page} pages={paged.pages} onPage={paged.setPage} />
      <div className="flex justify-between pl-[20%] text-xs text-fg-neutral-muted" style={look.nameWidth ? { paddingLeft: look.nameWidth } : undefined} aria-hidden>
        <span>{formatTime(fromMs)}</span>
        <span>{formatTime(toMs)}</span>
      </div>
      </div>
      <StateLegend entries={legend} look={look} testId="history-legend" />
    </div>
  )
}
