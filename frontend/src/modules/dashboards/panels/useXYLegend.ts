import { useEffect, useMemo, useState } from 'react'

import { ALL_SHOWN, canInvert, hiddenOf, legendInvert, legendNameClick, legendToggle, legendVisibleTold, seriesKeys, type LegendPick } from './legendClick'
import type { PanelProps } from './common'

// The legend choice of the trend, XY chart and candlestick panels: the same state table as the time series legend
// (legendClick.ts), held by series name and labels, kept nowhere. The panel draws only the series that are not hidden,
// and the floating chat is told how many are shown of all, as for a time series.
export interface XYLegendState {
  /** The series a click hid. */
  hidden: ReadonlySet<number>
  /** The series not shown: those a click hid, and those an override hides from the drawing (`hideFrom.viz`); their legend rows are dimmed and counted as hidden. */
  gone: ReadonlySet<number>
  /** The series hidden from the drawing in the panel settings: a click on their row does nothing. */
  locked: ReadonlySet<number>
  onName: (index: number, multi: boolean) => void
  onDot: (index: number) => void
  /** The search box's "All": every series shown again. */
  onAll: () => void
  /** "Invert": the shown rows hidden and the hidden ones shown; `canInvert` is false while every row is shown. */
  onInvert: () => void
  canInvert: boolean
  // the entry under the pointer or the keys' focus (null: none); the plot draws the other series dimmed
  focused: number | null
  onFocus: (index: number | null) => void
  /** The opacity a series is drawn with: 1, or DIMMED while another entry is the focused one. */
  opacityOf: (index: number) => number
}

export const DIMMED = 0.3

const NONE: ReadonlySet<number> = new Set()
const indexesOf = (text: string): number[] => (text === '' ? [] : text.split(',').map(Number))

/** `off`: the series an override leaves out of the legend (a name click on another hides them too); `viz`: those it hides from the drawing. */
export function useXYLegend(series: ReadonlyArray<{ name: string; labels?: Record<string, string> }>, onVisible: PanelProps['onVisible'], off: ReadonlySet<number> = NONE, viz: ReadonlySet<number> = NONE): XYLegendState {
  const [pick, setPick] = useState<LegendPick>(ALL_SHOWN)
  const [focus, setFocus] = useState<number | null>(null)
  const id = JSON.stringify(seriesKeys(series))
  // the keys change when their text does, not with each render's new array
  const keys = useMemo(() => JSON.parse(id) as string[], [id])
  // the two sets arrive as new objects each draw: kept by their text
  const offKey = [...off].join(',')
  const vizKey = [...viz].join(',')
  // the rows a click can show or hide: not those left out of the legend, nor those hidden from the drawing in the panel settings
  const inLegend = useMemo(() => { const o = new Set([...indexesOf(offKey), ...indexesOf(vizKey)]); return new Set(keys.filter((_, i) => !o.has(i))) }, [keys, offKey, vizKey])
  const locked = useMemo(() => new Set(indexesOf(vizKey)), [vizKey])
  const hidden = useMemo(() => hiddenOf(pick, keys), [pick, keys])
  const gone = useMemo(() => new Set([...hidden, ...indexesOf(vizKey)]), [hidden, vizKey])
  const total = keys.length
  useEffect(() => { onVisible?.(legendVisibleTold(gone, total)) }, [gone, total, onVisible])
  useEffect(() => () => onVisible?.(undefined), [onVisible])
  return {
    hidden,
    gone,
    locked,
    onName: (i, multi) => { if (!locked.has(i)) setPick((before) => legendNameClick(before, keys, i, multi, inLegend)) },
    onDot: (i) => { if (!locked.has(i)) setPick((before) => legendToggle(before, keys, i, inLegend)) },
    onAll: () => setPick(ALL_SHOWN),
    onInvert: () => setPick((before) => legendInvert(before, keys, inLegend)),
    canInvert: canInvert(pick, keys, inLegend),
    focused: focus,
    onFocus: setFocus,
    opacityOf: (i) => (focus === null || focus === i || gone.has(focus) ? 1 : DIMMED),
  }
}
