import { tokenColor } from '../format'
import HoverCard from '@/components/ui/HoverCard'
import { formatTime } from '../zoneTime'
import { heatColumnBars, heatScalePercent, type HeatGrid } from './distribution'

interface Props {
  // the cell under the pointer and where the box stands beside it
  at: { c: number; r: number; x: number; y: number; flip: boolean }
  grid: HeatGrid
  yHistogram: boolean
  colorScale: boolean
  lo: number
  hi: number
  token: string
  // the colour scale's gradient stops
  stops: string[]
  rowLabel: (row: number) => string
  cellText: (v: number) => string
  // tooltip.maxWidth/maxHeight, in px
  maxWidth?: number
  maxHeight?: number
}

// The heatmap's single tooltip when it draws more than a title: the cell, the column's rows as bars (yHistogram) and the
// cell's place on the colour scale (showColorScale).
export default function HeatmapTooltip({ at, grid, yHistogram, colorScale, lo, hi, token, stops, rowLabel, cellText, maxWidth, maxHeight }: Props) {
  const v = grid.cells[at.r]?.[at.c]
  const bars = heatColumnBars(grid.cells, at.c)
  const mark = heatScalePercent(v, lo, hi)
  return (
    <HoverCard className="w-48" x={at.x + 12} y={Math.max(0, at.y - 8)} style={{ ...(at.flip ? { left: 'auto', right: `calc(100% - ${at.x}px + 12px)` } : {}), ...(maxWidth ? { width: 'max-content', maxWidth } : {}), ...(maxHeight ? { maxHeight, overflow: 'hidden' } : {}) }} data-testid="heatmap-tooltip">
      <p className="font-mono">{formatTime(grid.times[at.c] * 1000)}{v !== null && v !== undefined && v > 0 ? ` · ${rowLabel(at.r)} · ${cellText(v)}` : ''}</p>
      {yHistogram && (
        <ul className="mt-1 flex max-h-32 flex-col-reverse overflow-hidden" data-testid="heatmap-tooltip-histogram">
          {bars.map((share, k) => (
            <li key={k} className="flex items-center gap-1" data-selected={k === at.r ? 'true' : 'false'}>
              <span className="w-12 shrink-0 truncate text-right text-fg-neutral-muted">{rowLabel(k)}</span>
              <span className="h-1.5 rounded-sm" style={{ width: `${share * 100}%`, background: tokenColor(token), opacity: k === at.r ? 1 : 0.6 }} />
            </li>
          ))}
        </ul>
      )}
      {colorScale && (
        <div className="mt-1" data-testid="heatmap-tooltip-scale">
          <div className="relative h-2 rounded-sm" style={{ background: `linear-gradient(to right, ${stops.join(', ')})` }}>
            {mark !== null && <span className="absolute -top-0.5 h-3 w-0.5 bg-bg-neutral-inverted" style={{ left: `${mark}%` }} data-testid="heatmap-tooltip-marker" />}
          </div>
          <div className="flex justify-between text-fg-neutral-muted"><span>{cellText(lo)}</span><span>{cellText(hi)}</span></div>
        </div>
      )}
    </HoverCard>
  )
}
