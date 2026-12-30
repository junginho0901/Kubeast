import { memo } from 'react'

import { tokenColor } from '../format'
import { formatTime } from '../zoneTime'
import { heatHidden, heatPaint, heatStrength, lazyLines, tipText } from './distribution'
import { CELL, heatFormatters, opacityOf, sameCellProps, type CellsProps } from './heatCellLook'
import { rowFloor } from './heatmapSelect'

/**
 * The heatmap's cells, up to 80 x 40 rectangles each with its title. They stand apart from the panel so that what moves
 * often (the pointer over a graph beside it, the hover, a dragged area) does not make them again: they are made when
 * `sameCellProps` says the picture changed.
 */
function Cells({ grid, color, hideLE, hideGE, gap, token, tipMode, richTip, rowUnit, rowDecimals, cellUnit, cellDecimals, at }: CellsProps) {
  const rows = grid.rows.length
  const spans = grid.spans && grid.spans.length === rows ? grid.spans : undefined
  const H = rows * CELL
  const { rowLabel, cellText } = heatFormatters(grid, { rowUnit, rowDecimals, cellUnit, cellDecimals, at })
  // an "all" tooltip lists the column's rows: made for that mode only, once a column
  const columnLines = lazyLines(tipMode, (c) => [formatTime(grid.times[c] * 1000), ...grid.cells.map((cr, k) => (cr[c] !== null && (cr[c] as number) > 0 ? `${rowLabel(k)} · ${cellText(cr[c] as number)}` : '')).filter(Boolean)])
  return (
    <>
      {grid.cells.map((row, r) => row.map((v, c) => {
        if (v === null || v <= 0 || grid.max <= 0 || heatHidden(v, { hideLE, hideGE })) return null
        const y = (1 - rowFloor(r + 1, rows, spans)) * H
        const h = (spans ? spans[r] : 1 / rows) * H
        const own = `${rowLabel(r)} · ${formatTime(grid.times[c] * 1000)} · ${cellText(v)}`
        const title = richTip ? null : tipText(tipMode, own, columnLines(c))
        const paint = heatPaint(color, token, heatStrength(v, grid.max, color))
        return (
          <rect key={`${r}-${c}`} x={c * CELL + gap / 2} y={y + gap / 2} width={CELL - gap} height={Math.max(0, h - gap)} fillOpacity={opacityOf(paint.strength)} style={{ fill: tokenColor(paint.token) }} data-testid="heatmap-cell">
            {title !== null && <title>{title}</title>}
          </rect>
        )
      }))}
    </>
  )
}

export const HeatmapCells = memo(Cells, sameCellProps)
