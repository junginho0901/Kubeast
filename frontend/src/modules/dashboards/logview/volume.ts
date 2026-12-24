// The volume bars over a logs panel: the lines this read brought, counted into equal spans of the panel's time range
// and coloured by level. It is the browser's own work on lines already held; it reads nothing. Dragging across bars
// asks the view to make that span its range (the view's one read), as a time series panel's drag does.

import type { LogLevel } from '../panels/logLines'

export const VOLUME_BARS = 48

export interface VolumeBar {
  startMs: number
  endMs: number
  error: number
  warn: number
  other: number
  total: number
  // the span was not read: the lines held start after it (the store's limit cut the older ones), so its count says nothing
  unread: boolean
}

export interface Volume {
  fromMs: number
  toMs: number
  bars: VolumeBar[]
  // the tallest bar's count (at least 1)
  max: number
  // lines held outside the range (a line the store timed a little past either end): not drawn
  outside: number
}

/** The held lines (their time and level) counted into `count` spans of [fromMs, toMs]; null when the range is not one. */
// `readFrom` (milliseconds) is the oldest line held when the store cut the list at its limit: spans that start before it are unread.
export function volumeOf(rows: { ts: string; level: LogLevel }[], fromMs: number, toMs: number, count: number = VOLUME_BARS, readFrom?: number): Volume | null {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs || count < 1) return null
  const step = (toMs - fromMs) / count
  const bars: VolumeBar[] = Array.from({ length: count }, (_, i) => ({ startMs: fromMs + i * step, endMs: fromMs + (i + 1) * step, error: 0, warn: 0, other: 0, total: 0, unread: readFrom !== undefined && fromMs + i * step < readFrom }))
  let outside = 0
  for (const r of rows) {
    const ms = Date.parse(r.ts)
    if (!Number.isFinite(ms) || ms < fromMs || ms > toMs) {
      outside++
      continue
    }
    const bar = bars[Math.min(count - 1, Math.floor((ms - fromMs) / step))]
    bar[r.level]++
    bar.total++
  }
  return { fromMs, toMs, bars, max: Math.max(1, ...bars.map((b) => b.total)), outside }
}

/** The range a drag from bar `a` to bar `b` (either order) narrows to; null for one bar (a click, not a drag) or a bad index. */
export function narrowTo(v: Volume, a: number, b: number): { fromMs: number; toMs: number } | null {
  const lo = Math.min(a, b)
  const hi = Math.max(a, b)
  if (lo === hi || lo < 0 || hi >= v.bars.length) return null
  return { fromMs: Math.round(v.bars[lo].startMs), toMs: Math.round(v.bars[hi].endMs) }
}

/** The bar a pointer at `fraction` (0 to 1) across the drawing is over. */
export const barAt = (v: Volume, fraction: number): number => Math.max(0, Math.min(v.bars.length - 1, Math.floor(fraction * v.bars.length)))

/** Bar heights in percent of the tallest, the level parts stacked (error at the bottom). */
export function barHeights(bar: VolumeBar, max: number): { error: number; warn: number; other: number } {
  const pct = (n: number) => (n / max) * 100
  return { error: pct(bar.error), warn: pct(bar.warn), other: pct(bar.other) }
}
