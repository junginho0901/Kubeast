import { formatField, formattedText } from '../format'
import type { At } from '@/utils/valueFormat'
import type { HeatColor, HeatGrid, TipMode } from './distribution'

export const CELL = 10
const OPACITY_FLOOR = 0.12

export const opacityOf = (strength: number) => OPACITY_FLOOR + (1 - OPACITY_FLOOR) * strength

interface Units {
  // where and when a date unit writes
  at?: At
  rowUnit: string | undefined
  rowDecimals: number | null | undefined
  cellUnit: string | undefined
  cellDecimals: number | null | undefined
}

/** How the heatmap writes a row's bound and a cell's count, from the units the panel's options and field give. */
export function heatFormatters(grid: Pick<HeatGrid, 'rows'>, units: Units) {
  const cellText = (v: number) => formattedText(formatField(v, { ...units.at, unit: units.cellUnit, decimals: units.cellDecimals ?? undefined }))
  const rowLabel = (i: number) => {
    const row = grid.rows[i]
    if (!row) return ''
    return row.upper !== null && Number.isFinite(row.upper) ? formattedText(formatField(row.upper, { ...units.at, unit: units.rowUnit, decimals: units.rowDecimals ?? undefined })) : row.label
  }
  return { cellText, rowLabel }
}

export interface CellsProps extends Units {
  grid: HeatGrid
  color: HeatColor
  hideLE: number | null
  hideGE: number | null
  gap: number
  token: string
  tipMode: TipMode
  // the box with the histogram or the colour scale draws the tooltip, so the cells carry no title
  richTip: boolean
}

/** Whether two draws of the cells are the same picture: the same answer, colour, hidden counts, gap, token, tooltip and units; nothing else (not the shared cursor's column, the hover or the area) is in it. */
export function sameCellProps(a: CellsProps, b: CellsProps): boolean {
  return a.grid === b.grid && a.token === b.token && a.gap === b.gap && a.tipMode === b.tipMode && a.richTip === b.richTip
    && a.hideLE === b.hideLE && a.hideGE === b.hideGE
    && a.rowUnit === b.rowUnit && a.rowDecimals === b.rowDecimals && a.cellUnit === b.cellUnit && a.cellDecimals === b.cellDecimals && a.at?.zone === b.at?.zone && a.at?.nowMs === b.at?.nowMs
    && a.color.scale === b.color.scale && a.color.exponent === b.color.exponent && a.color.steps === b.color.steps
    && a.color.min === b.color.min && a.color.max === b.color.max && a.color.reverse === b.color.reverse
    && a.color.ramp === b.color.ramp && a.color.fill === b.color.fill
}
