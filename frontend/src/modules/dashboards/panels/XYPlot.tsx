import { useContext, useState, type ReactNode } from 'react'

import LegendList, { type LegendEntry } from './LegendList'
import { legendDrawn, type LegendLayout } from './legendLayout'
import type { XYLegendState } from './useXYLegend'
import { dotsPath, GRID } from './plotMath'
import { nearestPoint, unitsAt, type ProbePoint, type ProbeText } from './plotProbe'
import { PlotOverlayContext, YAxisContext } from './yAxisLook'

// The frame the trend, XY chart and candlestick panels draw in: a plot area of 100 by 100 units stretched over its box
// (so nothing is measured), three grid lines, and the ends of both axes written beside it as words. Marks that must not
// stretch (a point, a line's width) are strokes with `vectorEffect="non-scaling-stroke"`, which keep their pixel width.

export default function XYPlot({ children, yTop, yBottom, xLeft, xRight, label, testId, legend, off, pick, layout, heads, onPlotClick, probe, onDirty }: {
  children: ReactNode; yTop: string; yBottom: string; xLeft: string; xRight: string; label: string; testId: string
  // the legend choice (useXYLegend): the names and colour marks click as a time series legend's do
  pick?: XYLegendState
  // the legend options of the panel (side, value columns, order, width, overflow, limit) and the heads of the value columns
  layout?: LegendLayout
  heads?: readonly string[]
  // an entry's menu items (its ⋯ shows only where it has some); a click on the plot, for a plot of one series whose legend is not drawn
  legend?: LegendEntry[]
  // the entries an override leaves out of the legend (hideFrom.legend): they are not listed, searched or counted
  off?: ReadonlySet<number>
  onPlotClick?: (e: { clientX: number; clientY: number }) => void
  probe?: Probe
  // told while the legend's search holds text (the viewer's own choice), so the frame keeps the drawing when the panel is far away
  onDirty?: (dirty: boolean) => void
}) {
  const listed = legend ? legend.map((_, i) => i).filter((i) => !off?.has(i)) : []
  const drawn = !!legend && legendDrawn(layout ?? NO_LAYOUT, listed.length)
  const side = layout?.right ?? false
  return (
    <div className={`flex h-full min-h-0 gap-1.5 ${side ? 'flex-row' : 'flex-col'}`}>
      <Plot {...{ yTop, yBottom, xLeft, xRight, label, testId, onPlotClick, probe }}>{children}</Plot>
      {legend && drawn && (
        <div className={side ? 'flex min-h-0 shrink-0' : 'flex max-h-[30%] min-h-0 flex-col gap-1'}>
          <LegendList entries={legend} off={off} pick={pick} layout={layout ?? NO_LAYOUT} heads={heads} prefix="xy" menuTestId="xy-row-menu" onDirty={onDirty} />
        </div>
      )}
    </div>
  )
}

const NO_LAYOUT: LegendLayout = { show: true, table: false, right: false, calcs: [], width: null, wrap: false, limit: null }

/** What the plot reads under the pointer: the points it may land on and what a click on one does. */
export interface Probe {
  points: readonly ProbePoint[]
  describe: (p: ProbePoint) => ProbeText
  /** The panel's tooltip is hidden: the point is still found for a click, nothing is drawn for it. */
  hideTip?: boolean
  onPick?: (e: { clientX: number; clientY: number; currentTarget?: unknown }, p: ProbePoint) => void
}

type Click = { clientX: number; clientY: number; currentTarget?: unknown }

function Plot({ children, yTop, yBottom, xLeft, xRight, label, testId, onPlotClick, probe }: { children: ReactNode; yTop: string; yBottom: string; xLeft: string; xRight: string; label: string; testId: string; onPlotClick?: (e: { clientX: number; clientY: number }) => void; probe?: Probe }) {
  const yAxis = useContext(YAxisContext)
  const [hover, setHover] = useState<{ p: ProbePoint; x: number; y: number } | null>(null)
  // the point nearest an event, from the box the svg has now; null where the box cannot be measured
  const hitAt = (e: { clientX: number; clientY: number; currentTarget?: unknown }): ProbePoint | null => {
    const el = e.currentTarget as { getBoundingClientRect?: () => { left: number; top: number; width: number; height: number } } | null | undefined
    if (!probe || typeof el?.getBoundingClientRect !== 'function') return null
    const box = el.getBoundingClientRect()
    const at = unitsAt(box, e.clientX, e.clientY)
    return at ? nearestPoint(probe.points, at.fx, at.fy, box.width, box.height) : null
  }
  const onMove = (e: { clientX: number; clientY: number; currentTarget?: unknown }) => {
    const p = hitAt(e)
    setHover((was) => (p === null ? (was === null ? was : null) : { p, x: e.clientX, y: e.clientY }))
  }
  const onClick = (e: Click) => {
    const p = hitAt(e)
    if (p && probe?.onPick) probe.onPick(e, p)
    else onPlotClick?.(e)
  }
  const clickable = !!onPlotClick || !!probe?.onPick
  const overlay = useContext(PlotOverlayContext)
  // the axes beside the plot: the first (its words are the props) and a second one of another unit, each on its side (hidden: none)
  const axes = [
    ...(yAxis?.placement === 'hidden' ? [] : [{ side: yAxis?.placement === 'right' ? 'right' : 'left', top: yTop, bottom: yBottom, label: yAxis?.label, colour: yAxis?.colour, width: yAxis?.width, border: yAxis?.border, id: 'xy-y-axis' }]),
    ...(yAxis?.second && yAxis.second.side !== 'hidden' ? [{ side: yAxis.second.side, top: yAxis.second.top, bottom: yAxis.second.bottom, label: yAxis.second.label, colour: yAxis.second.colour, width: yAxis.second.width, border: yAxis.second.border, id: 'xy-y2-axis' }] : []),
  ]
  const lefts = axes.filter((a) => a.side === 'left')
  const rights = axes.filter((a) => a.side === 'right')
  const plotCol = lefts.length + 1
  const columns = [...lefts.map(() => 'auto'), '1fr', ...rights.map(() => 'auto')].join(' ')
  return (
    <div className="grid min-h-0 min-w-0 flex-1 grid-rows-[1fr_auto] gap-x-2 gap-y-1 text-xs text-slate-400" style={{ gridTemplateColumns: columns }} data-testid={testId}>
      {axes.map((a) => {
        const onRight = a.side === 'right'
        const col = onRight ? plotCol + 1 + rights.indexOf(a) : 1 + lefts.indexOf(a)
        return (
          <div
            key={a.id}
            className={yAxis ? `flex min-w-0 gap-1 ${onRight ? 'border-l pl-1' : 'justify-end border-r pr-1'} ${a.border ? 'border-hairline' : 'border-transparent'}` : 'flex min-w-0'}
            style={{ gridColumn: col, gridRow: 1, ...(a.width ? { width: a.width } : {}), ...(a.colour ? { color: a.colour } : {}) }}
            data-testid={a.id}
            aria-hidden
          >
            {a.label && <span className="[writing-mode:vertical-rl] rotate-180 self-center text-center" data-testid={`${a.id === 'xy-y-axis' ? 'xy-y-label' : 'xy-y2-label'}`}>{a.label}</span>}
            <div className={`flex flex-col justify-between font-mono ${onRight ? 'text-left' : 'text-right'}`}>
              <span>{a.top}</span>
              <span>{a.bottom}</span>
            </div>
          </div>
        )
      })}
      <svg style={{ gridColumn: plotCol, gridRow: 1 }} viewBox="0 0 100 100" preserveAspectRatio="none" className="h-full min-h-0 w-full overflow-visible" role="img" aria-label={label} data-track
        {...(probe ? { onPointerMove: onMove, onPointerLeave: () => setHover(null) } : {})}
        {...(clickable ? { onClick, style: { gridColumn: plotCol, gridRow: 1, cursor: hover || onPlotClick ? 'pointer' : undefined }, ...(onPlotClick ? { 'data-menu': 'plot' } : {}) } : {})}>
        {yAxis?.grid !== false && GRID.map((y) => <line key={y} x1={0} x2={100} y1={y} y2={y} className="stroke-hairline" strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
        {children}
        {hover && !probe?.hideTip && <path d={dotsPath([hover.p])} fill="none" className="stroke-primary-400" strokeWidth={9} strokeLinecap="round" vectorEffect="non-scaling-stroke" data-testid="xy-probe-dot" />}
      </svg>
      {overlay && <div className="pointer-events-none relative min-h-0" style={{ gridColumn: plotCol, gridRow: 1 }} aria-hidden data-testid="xy-overlay">{overlay}</div>}
      <div className="flex justify-between font-mono" style={{ gridColumn: plotCol, gridRow: 2 }} aria-hidden>
        <span>{xLeft}</span>
        <span>{xRight}</span>
      </div>
      {hover && !probe?.hideTip && (
        <div className="pointer-events-none fixed z-50 max-w-xs whitespace-pre-line rounded-md border border-solid border-hairline bg-slate-800 px-2 py-1 text-xs text-ink shadow-sm" style={{ left: hover.x + 12, top: hover.y + 12 }} role="tooltip" data-testid="xy-probe-tip">
          {(() => { const d = probe?.describe(hover.p); return d?.tip ?? d?.label })()}
        </div>
      )}
    </div>
  )
}
