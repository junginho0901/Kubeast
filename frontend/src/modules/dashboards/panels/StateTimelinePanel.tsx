import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { tokenColor } from '../format'
import { formatTime } from '../zoneTime'
import type { PanelProps } from './common'
import { allAt, FILL_MAX, lookOf, SHOW_WHEN, stateFill, stateRows, titleOnEnter } from './states'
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

// A state timeline panel: one row a series, each stretch of one state a block as long as it lasted. The blocks are
// plain elements placed by percent, so the panel needs no measuring, and each row says in words how often its state changed.
export default function StateTimelinePanel(props: PanelProps) {
  // the grants the value menus need are read only where the dashboard gave the panel its environment
  if (!props.rowEnv || !props.cluster) return <StateTimelineBody {...props} itemsFor={NO_VALUE_LINKS} />
  return <WithValueLinks rowEnv={props.rowEnv} cluster={props.cluster}>{(itemsFor) => <StateTimelineBody {...props} itemsFor={itemsFor} />}</WithValueLinks>
}

function StateTimelineBody({ panel, result, fromMs, toMs, rowEnv, itemsFor, syncKey, onZoom, annotations }: PanelProps & { itemsFor: ItemsFor }) {
  const { t } = useTranslation()
  const links = rowEnv ? panel.fieldDefaults?.links : undefined
  const click = useClickMenu('state-span-menu')
  const look = lookOf(panel)
  const { rows, legend } = useMemo(() => stateRows(panel, result.frames, fromMs, toMs, look.merge), [panel, result.frames, fromMs, toMs, look.merge])
  const range = Math.max(1, (toMs - fromMs) / 1000)
  const held = look.unpaged ? rows.slice(0, look.perPage) : rows
  const paged = usePaged(held, look.perPage)
  const room = useRowsRoom<HTMLUListElement>()
  const rowMin = rowMinPx(room.height, paged.shown.length)
  const axis = useTimeAxisPointer({ syncKey, fromMs, toMs, onZoom })
  return (
    <div className={`flex h-full min-h-0 gap-1.5 ${look.legendRight ? 'flex-row' : 'flex-col'}`} data-testid="state-timeline-panel" data-rows={rows.length}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1.5">
      <ul ref={room.ref} className="flex min-h-0 flex-1 flex-col gap-1 overflow-auto py-1 [overflow-anchor:none]" {...axis.handlers}>
        {paged.shown.map((row, i) => {
          const now = row.spans[row.spans.length - 1]?.text ?? ''
          const itemsOf = (text: string, span?: { fromSec: number; toSec: number }) => itemsFor(seriesLinkRow(row.name, row.labels, text, null, span === undefined ? undefined : span.fromSec * 1000, undefined, span === undefined ? undefined : (span.toSec - span.fromSec) * 1000), row.labels, links)
          const rowItems = itemsOf(now)
          const linked = itemCount(rowItems) > 0
          return (
            <li key={`${row.name}-${i}`} className="group/vrow grid min-w-0 flex-1 grid-cols-[minmax(0,20%)_1fr] items-stretch gap-2 text-xs" style={{ minHeight: rowMin, ...(look.nameWidth ? { gridTemplateColumns: `minmax(0,${look.nameWidth}px) 1fr` } : {}) }} data-testid="state-row" data-changes={row.changes}>
              <span className="flex min-w-0 items-center gap-1 self-center">
                <span className="min-w-0 truncate text-fg-neutral-muted" title={row.name}>{row.name}</span>
                <ValueMenuButton name={row.name} items={rowItems} testId="state-row-menu" />
              </span>
              <div className="relative min-w-0" data-track role="img" aria-label={t('dashboards.chart.stateRow', { name: row.name, count: row.spans.length, changes: row.changes, now })}>
                {row.spans.map((s, j) => {
                  if (!s.token) return null
                  const frac = (s.toSec - s.fromSec) / range
                  const showText = look.show === 'always' || (look.show === 'auto' && frac >= SHOW_WHEN)
                  return (
                    <span
                      key={`${look.tip}-${j}`}
                      className={`absolute flex items-center overflow-hidden whitespace-nowrap rounded-md border border-solid px-1 text-fg-neutral forced-color-adjust-none ${look.align === 'center' ? 'justify-center' : look.align === 'right' ? 'justify-end' : ''}`}
                      style={{
                        cursor: linked ? 'pointer' : undefined,
                        left: `${((s.fromSec - fromMs / 1000) / range) * 100}%`,
                        width: `${frac * 100}%`,
                        top: `${((1 - look.rowHeight) / 2) * 100}%`,
                        height: `${look.rowHeight * 100}%`,
                        background: stateFill(s.token, look.fillOpacity),
                        borderColor: tokenColor(s.token),
                        borderWidth: look.lineWidth,
                      }}
                      title={look.tip === 'none' || look.tip === 'multi' ? undefined : t('dashboards.chart.spanTitle', { name: row.name, text: s.text, from: formatTime(s.fromSec * 1000), to: formatTime(s.toSec * 1000) })}
                      onMouseEnter={look.tip !== 'multi' ? undefined : titleOnEnter(() => `${formatTime(s.fromSec * 1000)}\n${allAt(rows.map((r) => ({ name: r.name, text: r.spans.find((x) => x.fromSec <= s.fromSec && s.fromSec < x.toSec)?.text ?? '' })), look.tipSort)}`)}
                      data-testid="state-span"
                      data-token={s.token}
                      data-text={s.text}
                      {...(linked ? { onClick: (e: { clientX: number; clientY: number }) => click.show(e, () => itemsOf(s.text, s),`${row.name} · ${s.text}`), 'data-menu': 'span' } : {})}
                    >
                      {showText && <span className={look.fillOpacity > FILL_MAX ? 'truncate rounded-sm bg-bg-layer-default px-0.5' : 'truncate'}>{s.text}</span>}
                    </span>
                  )
                })}
                <AnnotationTicks marks={annotations} fromMs={fromMs} toMs={toMs} />
                {axis.frac !== null && <span aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-bg-neutral-solid" style={{ left: `${axis.frac * 100}%` }} data-testid="shared-cursor" />}
              </div>
            </li>
          )
        })}
      </ul>
      {click.menu}
      <DragBand selection={axis.selection} />
      {held.length < rows.length && <p className="shrink-0 text-xs text-fg-neutral-muted" role="status" data-testid="state-rows-left-out">{t('dashboards.chart.rowsLeftOut', { count: rows.length - held.length })}</p>}
      <RowPager page={paged.page} pages={paged.pages} onPage={paged.setPage} />
      <div className="flex justify-between pl-[20%] text-xs text-fg-neutral-muted" style={look.nameWidth ? { paddingLeft: look.nameWidth } : undefined} aria-hidden>
        <span>{formatTime(fromMs)}</span>
        <span>{formatTime(toMs)}</span>
      </div>
      </div>
      <StateLegend entries={legend} look={look} testId="state-legend" />
    </div>
  )
}
