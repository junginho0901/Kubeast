// The enlarged panel's fan-out: one drawing split into one per series or one per value of a label, for the person
// looking (the address's `fanout` says which, so the split view can be shared). Each cell is the panel again with the
// frames of its part; nothing is read more than the panel reads (the requests are the same, so the reads are shared).

import type { Frame } from './queries'
import type { PanelResult } from './panels/common'

export type FanMode = { by: 'series' } | { by: 'label'; label: string }

/** The most cells one fan-out draws; the rest are said as a count. */
export const FAN_MAX_CELLS = 12

/** The mode an address's `fanout` value names (`series` or `label:<name>`), or null for none or any other text. */
export function fanModeOf(value: string | null | undefined): FanMode | null {
  if (!value) return null
  if (value === 'series') return { by: 'series' }
  if (value.startsWith('label:') && value.length > 6 && value.length <= 100) return { by: 'label', label: value.slice(6) }
  return null
}

export const fanParam = (mode: FanMode | null): string | null => (mode === null ? null : mode.by === 'series' ? 'series' : `label:${mode.label}`)

/** The label names the frames carry, sorted. */
export function fanLabels(frames: readonly Frame[]): string[] {
  const names = new Set<string>()
  for (const f of frames) for (const k of Object.keys(f.labels ?? {})) names.add(k)
  return [...names].sort()
}

export interface FanCell {
  key: string
  title: string
}

/** A series' key: its query, name and labels, never its place, so a cell finds its series in the answer as drawn (after transformations and the top-series cut) as in the one read. */
export const seriesKey = (f: Frame): string => JSON.stringify([f.refId, f.name, Object.entries(f.labels ?? {}).sort(([a], [b]) => a.localeCompare(b))])

/** The cells of a mode over the frames (a series by its key, or a label's value; frames without the label are one cell of "no value"), and how many were left out past FAN_MAX_CELLS. Make them from the frames as drawn, which the cells filter. */
export function fanCells(frames: readonly Frame[], mode: FanMode): { cells: FanCell[]; more: number } {
  const all: FanCell[] = []
  if (mode.by === 'series') {
    const seen = new Set<string>()
    for (const f of frames) {
      const key = seriesKey(f)
      if (!seen.has(key)) { seen.add(key); all.push({ key, title: f.name || f.refId }) }
    }
  } else {
    const seen = new Set<string>()
    for (const f of frames) {
      const v = f.labels?.[mode.label] ?? ''
      if (!seen.has(v)) { seen.add(v); all.push({ key: v, title: v === '' ? '-' : `${mode.label}=${v}` }) }
    }
    all.sort((a, b) => a.key.localeCompare(b.key))
  }
  return { cells: all.slice(0, FAN_MAX_CELLS), more: Math.max(0, all.length - FAN_MAX_CELLS) }
}

/** The result with only the frames of one cell. */
export function narrowTo(result: PanelResult, mode: FanMode, key: string): PanelResult {
  const frames = mode.by === 'series'
    ? result.frames.filter((f) => seriesKey(f) === key)
    : result.frames.filter((f) => (f.labels?.[mode.label] ?? '') === key)
  return { ...result, frames }
}
