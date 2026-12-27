// A host map's cells, made from the series a panel's queries already read: a cell a series (a node, a pod, any series),
// its value the panel's reducer of it, its colour the field's thresholds as the bar gauge's. The cells are laid out by the
// console's node map (pages/cluster-view/nodeMapLayout.ts layoutMap), one dot a cell.

import { thresholdToken } from '../format'
import type { Panel } from '../model'
import type { Frame } from '../queries'
import { fieldFor, rangeOf, reduced } from './common'
import type { CellSize } from '@/utils/cellGrid'

/** The most cells drawn: the series limit of a panel's read. */
export const HOST_MAX = 200

export type HostState = 'ok' | 'warn' | 'crit' | 'none'

export interface HostCell {
  name: string
  value: number | null
  token: string
  // the state also drawn as a mark in the cell, so that the colour is not the only sign
  state: HostState
  // the series' own field, to write its value
  index: number
}

const stateOf = (token: string): HostState => (token === 'state-crit' ? 'crit' : token === 'state-warn' ? 'warn' : 'ok')

/** The cells of a panel's series, at most HOST_MAX, a series with no value kept (as no data) and how many were left out. */
export function hostCells(panel: Panel, frames: Frame[]): { cells: HostCell[]; left: number } {
  const used = frames.slice(0, HOST_MAX)
  const values = used.map((f) => reduced(panel, f))
  const fields = used.map((f, i) => fieldFor(panel, f, i))
  const { min, max } = rangeOf(panel.fieldDefaults ?? {}, values)
  const cells = used.map((f, i) => {
    const token = thresholdToken(values[i], fields[i].thresholds, min, max) ?? 'neutral'
    return { name: f.name, value: values[i], token, state: values[i] === null ? ('none' as const) : stateOf(token), index: i }
  })
  return { cells, left: Math.max(0, frames.length - HOST_MAX) }
}

/** The cells as `layoutMap` sizes them: one dot each. */
export function mapEntries(cells: HostCell[]): CellSize[] {
  return cells.map(() => ({ counts: { total: 1 } }))
}
