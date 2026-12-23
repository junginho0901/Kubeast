// A panel's read once its extra requests are answered: the comparison's series moved onto the range and named by how long
// before, then the pinned values' series named by their value. A panel with neither keeps the read as it came.

import { mergePins, type Pins } from './pins'
import type { PanelRequest } from './queries'
import { mergeCompare } from './timeCompare'
import type { PanelRead } from './usePanelResult'

/** Every request a panel sends: its own, the comparison's, the pinned values'. */
export const askedRequests = (own: PanelRequest[], earlier: PanelRequest[], pinned: PanelRequest[]): PanelRequest[] => [...own, ...earlier, ...pinned]

/** The panel title's hover text: its description or title, then when the answer it draws was last read (the cached read's own time). */
export function readTitle(base: string, readAt: number | undefined, readText: string): string {
  return readAt === undefined ? base : [base, readText].filter(Boolean).join(' — ')
}

export function assembleRead(raw: PanelRead, compare: number, compareLabel: string, pins: Pins | null, pinnedCount: number): PanelRead {
  const compared = compare > 0 && raw.result ? mergeCompare(raw.result, compare, compareLabel) : raw.result
  const pinned = !!pins && pinnedCount > 0 && !!compared
  if (compared === raw.result && !pinned) return raw
  return { ...raw, result: compared && pinned ? mergePins(compared, pins) : compared }
}
