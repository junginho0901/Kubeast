import { useEffect, useRef, useState } from 'react'
import uPlot from 'uplot'

// The cursor the dashboard's graphs share (the dashboard's `cursorSync`), for panels that are not drawn by uPlot: a state
// timeline, a status history and candlesticks. It joins the group uPlot keeps under the same key as a client of its own, so
// a graph's cursor is seen here as a time and a pointer over one of these panels moves the cursor of every graph.

/** Where in the range (0 to 1) a time falls; null for a time outside it or no time. */
export function fractionOf(sec: number | null | undefined, fromMs: number, toMs: number): number | null {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || !(toMs > fromMs)) return null
  const f = (sec * 1000 - fromMs) / (toMs - fromMs)
  return f >= 0 && f <= 1 ? f : null
}

/** The time (seconds) a place in the range (0 to 1) stands for. */
export const secOf = (frac: number, fromMs: number, toMs: number): number => (fromMs + frac * (toMs - fromMs)) / 1000

/** What uPlot reads of the client that sent an event: the scale values of its cursor and the pointer event behind it. */
export interface Sender { cursor?: { sync?: { values?: (number | null)[] }; event?: { buttons?: number } } }

/**
 * The place in the range (0 to 1) a cursor event of another client moves ours to: a graph's cursor at a time (null off the
 * plot or outside the range), or undefined for an event to leave alone: a kind other than a move, or one from a panel whose
 * pointer is held down (a drag, which is that panel's own business and would move the cursor of every other panel).
 */
export function cursorFromEvent(type: string, src: Sender | null, fromMs: number, toMs: number): number | null | undefined {
  if (type !== 'mousemove') return undefined
  if ((src?.cursor?.event?.buttons ?? 0) !== 0) return undefined
  return fractionOf(src?.cursor?.sync?.values?.[0], fromMs, toMs)
}

/**
 * `snap` turns the place an event gives into the place the panel keeps (a heatmap keeps the middle of the column it falls in),
 * so a cursor moving inside one such step sets the same value again, which React does not draw again.
 */
export function useSharedCursor(syncKey: string | undefined, fromMs: number, toMs: number, snap?: (frac: number | null) => number | null): { frac: number | null; publish: (frac: number | null) => void } {
  const [frac, setFrac] = useState<number | null>(null)
  const range = useRef({ fromMs, toMs, snap })
  range.current = { fromMs, toMs, snap }
  const client = useRef<{ pub: (type: string, src: Sender | null) => void; cursor: { sync: { values: (number | null)[]; scales: (string | null)[] }; event: { type: string; buttons: number }; drag: { _x: boolean; _y: boolean } }; axes: { side: number }[] } | null>(null)
  useEffect(() => {
    if (!syncKey) return
    const self = {
      // an event from another client: a graph's cursor at a time, or off the plot
      pub: (type: string, src: Sender | null) => {
        const next = cursorFromEvent(type, src, range.current.fromMs, range.current.toMs)
        if (next !== undefined) setFrac(range.current.snap ? range.current.snap(next) : next)
      },
      cursor: { sync: { values: [null, null] as (number | null)[], scales: ['x', null] as (string | null)[] }, event: { type: 'mousemove', buttons: 0 }, drag: { _x: false, _y: false } },
      axes: [{ side: 2 }],
    }
    client.current = self
    const group = uPlot.sync(syncKey)
    group.sub(self as unknown as uPlot)
    return () => {
      group.unsub(self as unknown as uPlot)
      client.current = null
      setFrac(null)
    }
  }, [syncKey])
  const publish = (f: number | null) => {
    const self = client.current
    if (!self || !syncKey) return
    self.cursor.sync.values[0] = f === null ? null : secOf(f, range.current.fromMs, range.current.toMs)
    // a negative place hides the cursor of the graphs
    uPlot.sync(syncKey).pub('mousemove', self as unknown as uPlot, f === null ? -1 : 1, 0.5, 1, 1, 0)
    // a panel that snaps draws only the cursor others send (its own pointer already marks the column it is over)
    if (!range.current.snap) setFrac(f)
  }
  return { frac: syncKey ? frac : null, publish }
}
