import type { Link, Panel } from '../model'
import type { Frame } from '../queries'
import { optionsOf } from './common'
import { seriesLinkRow } from './dataLinks'
import type { ItemsFor, ValueItems } from './valueItems'
import { roleFrames } from './xy'

// What a drawn mark of a histogram, candlestick, geomap or canvas panel opens: the items of the series it is drawn from.

/** The items of a series' own labels and the field's links, with the value text and number the mark shows and, when it has one, its time in milliseconds. */
export function frameItems(itemsFor: ItemsFor, frame: Frame, name: string, text: string, value: number | null, links: Link[] | undefined, timeMs?: number | null): ValueItems {
  return itemsFor(seriesLinkRow(name, frame.labels, text, value, timeMs), frame.labels, links)
}

/** The frame a histogram's series `s` counts, or null when the panel combined several series into one: such a bar belongs to no one series (one series combined is still that series). */
export function histogramFrame(panel: Panel, frames: readonly Frame[], s: number): Frame | null {
  if (optionsOf(panel).combine === true && frames.length > 1) return null
  return frames[s] ?? null
}

/** The series the candles are drawn from: the one named close when the candles are read by role, else the first. */
export function candleFrame(panel: Panel, frames: Frame[], fromRoles: boolean): Frame | null {
  return (fromRoles ? roleFrames(panel, frames).close : undefined) ?? frames[0] ?? null
}

/** The series a canvas element reads, by the name of its field; null for an element with no field or one no series carries. */
export function canvasFrame(frames: readonly Frame[], field: string): { frame: Frame; index: number } | null {
  if (field === '') return null
  const index = frames.findIndex((f) => f.name === field)
  return index < 0 ? null : { frame: frames[index], index }
}
