// The time range moved by hand on the view: a span picked on a graph (drag to zoom), the range twice as long around its
// middle (zoom out) and the range moved by half its length (back, forward) — each a new absolute range in milliseconds,
// which is written into the address as from and to, so the panels read once more for it and a link opens it as it was.

/** The shortest range a drag may pick; a smaller drag is a click. */
export const MIN_ZOOM_MS = 1000
/** How far from now a range's end may be for a move to now to count as no move. */
export const NOW_SLACK_MS = 60_000
/** The longest range zoom out makes. */
export const MAX_SPAN_MS = 366 * 86_400_000

export interface MsRange {
  fromMs: number
  toMs: number
}

/** A graph's picked span (seconds since 1970, as uPlot reads its scale) as a range; null for a click or a span that is no range. */
export function pickedRange(fromSec: number, toSec: number): MsRange | null {
  if (!Number.isFinite(fromSec) || !Number.isFinite(toSec)) return null
  const fromMs = Math.round(Math.min(fromSec, toSec) * 1000)
  const toMs = Math.round(Math.max(fromSec, toSec) * 1000)
  return toMs - fromMs >= MIN_ZOOM_MS ? { fromMs, toMs } : null
}

/** The range twice as long around its middle, at most a year; a range already longer than that keeps its length. */
export function zoomedOut(r: MsRange): MsRange {
  const own = Math.max(r.toMs - r.fromMs, MIN_ZOOM_MS)
  const span = Math.max(own, Math.min(own * 2, MAX_SPAN_MS))
  const middle = (r.fromMs + r.toMs) / 2
  return { fromMs: Math.round(middle - span / 2), toMs: Math.round(middle + span / 2) }
}

/** The range with no time past now: one that ends later moves back to end at now, keeping its length. */
export function cutFuture(r: MsRange, nowMs: number): MsRange {
  if (r.toMs <= nowMs) return r
  const by = r.toMs - nowMs
  return { fromMs: r.fromMs - by, toMs: nowMs }
}

/** The range a move makes, never ending past now; null when it is the range already shown (a press that changes nothing). */
export function movedRange(r: MsRange, how: (r: MsRange) => MsRange, nowMs: number): MsRange | null {
  const next = cutFuture(how(r), nowMs)
  // a range that ended a moment ago (the page was read some seconds back) moved to end at now is the range already shown
  const sameLength = next.toMs - next.fromMs === r.toMs - r.fromMs
  return sameLength && Math.abs(next.toMs - r.toMs) <= NOW_SLACK_MS ? null : next
}

/** The range moved by half its length, back (-1) or forward (1). */
export function shifted(r: MsRange, dir: -1 | 1): MsRange {
  const by = Math.round(((r.toMs - r.fromMs) / 2) * dir)
  return { fromMs: r.fromMs + by, toMs: r.toMs + by }
}

/** How long a click on a graph waits for a second one before it is a click: a double click is the zoom out and opens no menu. */
export const DOUBLE_CLICK_MS = 300

/**
 * Splits a click from a double click: `click` runs `run` after DOUBLE_CLICK_MS unless `double` came first, which cancels it
 * and says so (true). Where a double click does nothing (`enabled` false) a click runs at once.
 */
export function clickOrDouble<E>(run: (e: E) => void, enabled: () => boolean, ms = DOUBLE_CLICK_MS): { click: (e: E) => void; double: () => boolean; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null
  // whether the click before the latest one had already acted when the latest came: a slow double click (the gap past ms) is
  // then a click that acted and one more, not a zoom out
  let ran = false
  let firstRan = false
  const cancel = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }
  return {
    click: (e) => {
      if (!enabled()) {
        run(e)
        return
      }
      cancel()
      firstRan = ran
      ran = false
      timer = setTimeout(() => {
        timer = null
        ran = true
        run(e)
      }, ms)
    },
    double: () => {
      const waiting = timer !== null
      cancel()
      return !firstRan && (waiting || enabled())
    },
    cancel,
  }
}

/** The range moved with the time axis dragged by `dxPx` over a plot `widthPx` wide: dragging right shows what was earlier. A range of no width or a drag of none moves nothing. */
export function pannedRange(r: MsRange, dxPx: number, widthPx: number): MsRange {
  if (!(widthPx > 0) || !Number.isFinite(dxPx) || dxPx === 0) return r
  const by = Math.round(-(dxPx / widthPx) * (r.toMs - r.fromMs))
  return { fromMs: r.fromMs + by, toMs: r.toMs + by }
}

/**
 * Lets the time axis of a graph be dragged to move the range: on a press on `axis` the pointer's moves are read to the
 * release, which gives the moved range (never ending past `nowMs`) through `done`. Returns the way to take it off again.
 */
export function panByAxis(axis: HTMLElement, read: { range: () => MsRange; width: () => number; now: () => number; done: (r: MsRange) => void }): () => void {
  const down = (e: MouseEvent) => {
    if (e.button !== 0) return
    const x0 = e.clientX
    const r0 = read.range()
    const up = (u: MouseEvent) => {
      window.removeEventListener('mouseup', up)
      const moved = cutFuture(pannedRange(r0, u.clientX - x0, read.width()), read.now())
      if (moved.fromMs !== r0.fromMs || moved.toMs !== r0.toMs) read.done(moved)
    }
    window.addEventListener('mouseup', up)
  }
  axis.addEventListener('mousedown', down)
  return () => axis.removeEventListener('mousedown', down)
}
