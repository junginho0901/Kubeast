import { createContext, type ReactNode } from 'react'

import type { Panel } from '../model'
import type { Tick } from './plotMath'
import { customOf } from './timeseries'

/** The words of a further y axis (another unit and side), set beside the plot with the first axis. */
export interface SecondAxis {
  top: string
  bottom: string
  side: 'left' | 'right' | 'hidden'
  label?: string
  colour?: string
  width?: number
  border?: boolean
  /** With the axes switch: the ticks of this axis, instead of its two ends. */
  ticks?: readonly Tick[]
}

/**
 * How the y axis of a plot is set out (a trend panel's custom.axis* options): its side or none, a title, a fixed width, the
 * grid and border lines, a colour for its words, and the words of a second axis. A panel gives it to XYPlot through the
 * context; with none the plot is drawn as the XY chart and the candlestick draw it.
 */
export interface YAxisLook {
  placement?: 'left' | 'right' | 'hidden'
  label?: string
  width?: number
  grid?: boolean
  border?: boolean
  colour?: string
  second?: SecondAxis
}

/** The y axis the panel's custom.axis* settings describe, for the kinds that read them only with the axes switch. */
export function axisLookOf(panel: Panel): YAxisLook {
  const c = customOf(panel)
  return {
    placement: c.axisPlacement === 'right' || c.axisPlacement === 'hidden' ? c.axisPlacement : undefined,
    label: c.axisLabel || undefined,
    width: typeof c.axisWidth === 'number' && c.axisWidth > 0 ? c.axisWidth : undefined,
    grid: c.axisGridShow === false ? false : undefined,
    border: c.axisBorderShow === true,
  }
}

export const YAxisContext = createContext<YAxisLook | undefined>(undefined)

/** Something laid over the plot's own cell (the values above the bars), which is HTML so its text is not stretched with the 100 by 100 plot. */
export const PlotOverlayContext = createContext<ReactNode>(null)
