// The panel's max data points and the size a read is expected to have.
// Nothing here reads a store: the size is worked out from the range, the step and an answer already received.

/** The most points a range read may ask of one series: the metrics store's own limit (dashboards-service `safeResolution`). */
export const POINTS_CEILING = 11000

/** The pool refuses an answer of more samples than this (the panel says "too heavy"). */
export const SAMPLES_CEILING = 500000

/** The most a query may ask for in max data points: twice the pixels of the panel, never past the store's limit. */
export function pointsCap(widthPx: number): number {
  return Math.min(POINTS_CEILING, Math.max(1, Math.round(widthPx) * 2))
}

/** What a typed max data points is saved as: nothing for an empty box, a whole number of at least 1, else the value it had. */
export function committedPoints(typed: string, held: string): string {
  if (typed.trim() === '') return ''
  const n = Math.round(Number(typed))
  return Number.isFinite(n) && n >= 1 ? String(n) : held
}

/** The panel's own max data points (its `ext.maxDataPoints`, the key an import writes), held to the cap of its width; none when it holds none. */
export function panelPoints(ext: Record<string, unknown> | undefined, widthPx: number, ceilingOnly = false): number | undefined {
  const v = ext?.maxDataPoints
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 1) return undefined
  return Math.min(Math.round(v), ceilingOnly ? POINTS_CEILING : pointsCap(widthPx > 0 ? widthPx : POINTS_CEILING / 2))
}

export interface ReadSize {
  // the points one series holds: the range over the step, or one for an instant read
  points: number
  // the series of an answer already received, when there is one
  series?: number
  // series times points, when the series is known
  samples?: number
  // the read is over the store's points limit or the pool's samples limit
  heavy: boolean
  // `samples` is what the store itself said it read (stats=all, totalQueryableSamples), not series times points
  fromStore?: boolean
}

/**
 * The size with the samples the store said it read of the last answer, as information only: "heavy" stays the estimate, since the
 * store counts what it evaluated (every input series at every step) and the pool's limit counts the samples of the answer it keeps.
 * With none (null, or a store that gives no stats) the size stays the estimate.
 */
export function withStoreSamples(size: ReadSize | null, samples: number | null | undefined): ReadSize | null {
  if (!size || typeof samples !== 'number' || !Number.isFinite(samples) || samples < 0) return size
  return { ...size, samples, fromStore: true }
}

/**
 * What the store said it read for a whole range: the samples of a read cost, only when that read asked for every point of the range.
 * A read that went through what the tab held asked for the tail alone, so its count says nothing of the whole range.
 */
export function wholeReadSamples(cost: { samples?: number | null; askedPoints?: number; wholePoints?: number } | undefined): number | null | undefined {
  if (!cost) return undefined
  return cost.askedPoints === undefined || cost.askedPoints === cost.wholePoints ? cost.samples : undefined
}

/** What a read is expected to bring, from the range and step it is sent with and the series of an earlier answer; null with no step. */
export function readSize(args: { rangeSec: number; stepSec?: number; instant?: boolean; series?: number }): ReadSize | null {
  const { rangeSec, stepSec, instant, series } = args
  if (!instant && !(stepSec && stepSec > 0 && rangeSec > 0)) return null
  const points = instant ? 1 : Math.floor(rangeSec / (stepSec as number)) + 1
  const samples = series === undefined ? undefined : series * points
  return { points, ...(series === undefined ? {} : { series, samples }), heavy: points > POINTS_CEILING || (samples !== undefined && samples > SAMPLES_CEILING) }
}
