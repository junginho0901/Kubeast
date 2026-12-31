// The panel as its body draws it: where a unit writes a date, the dashboard's zone and the moment "from now" is counted
// from go with the field's settings. Neither is ever saved.

import { useEffect, useMemo, useState } from 'react'

import { isDateUnit, isFromNow } from '@/utils/valueFormat'

import type { Panel } from './model'
import type { Frame } from './queries'
import { settingsOfFrame } from './transforms/types'

/** How often a "from now" text is written again while it can be seen. */
export const FROM_NOW_MS = 30_000

/** Every unit a panel may write a value in: its defaults, its overrides, a heatmap's own two and what its answer says. */
function unitsOf(panel: Panel, frames: readonly Frame[] = []): string[] {
  const options = (panel.options ?? {}) as { yAxis?: { unit?: unknown }; cellValues?: { unit?: unknown } }
  return [
    panel.fieldDefaults?.unit,
    ...(panel.overrides ?? []).map((o) => o.set?.unit),
    options.yAxis?.unit,
    options.cellValues?.unit,
    // a step may give a field its own
    ...frames.map((f) => settingsOfFrame(f)?.unit),
  ].filter((u): u is string => typeof u === 'string')
}

/** The panel with the zone and the moment its date units are written with; the same object where it writes no date. */
export function drawnPanel(panel: Panel, zone: string | undefined, nowMs: number, frames?: readonly Frame[]): Panel {
  if (!unitsOf(panel, frames).some(isDateUnit)) return panel
  return { ...panel, fieldDefaults: { ...panel.fieldDefaults, zone: zone ?? '', nowMs } }
}

/**
 * drawnPanel for a panel on a screen: a new one for each answer and, while it is `watched` (near the screen, its tab
 * shown) and writes a time from now, one every FROM_NOW_MS and one as soon as it is watched again. Nothing is read.
 */
export function useDrawnPanel(panel: Panel, zone: string | undefined, frames: readonly Frame[] | undefined, watched: boolean, readAt: unknown): Panel {
  const ticking = watched && unitsOf(panel, frames).some(isFromNow)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!ticking) return
    const again = () => setTick((n) => n + 1)
    const first = setTimeout(again, 0)
    const id = setInterval(again, FROM_NOW_MS)
    return () => {
      clearTimeout(first)
      clearInterval(id)
    }
  }, [ticking])
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the moment is taken again for a new answer and each tick
  return useMemo(() => drawnPanel(panel, zone, Date.now(), frames), [panel, zone, frames, readAt, tick])
}
