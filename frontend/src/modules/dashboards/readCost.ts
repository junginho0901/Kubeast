// What one query of a panel cost (the heavy query mark, 5-8): how long the store took to answer, how many points and
// series came back and, for a range read that went through what the tab held, how few of its points it had to ask for.
// Measured on the read itself (the wait for one of the six places is not in it) and kept with the answer; nothing here
// asks the store for more.

import type { TFunction } from 'i18next'

export interface ReadCost {
  refId: string
  // of a panel asked of several clusters: the cluster read
  cluster?: string
  // milliseconds from sending the read to its answer
  ms: number
  // points (or log lines) in the answer, and its series
  points: number
  series: number
  // a range read through the held range: the points the store was asked for and the points of the whole range
  askedPoints?: number
  wholePoints?: number
  // the samples the store says it read for a Prometheus range read (summed over the reads it took); null when the store
  // does not say, absent for a read that has no such count
  samples?: number | null
}

/** From this many milliseconds a read is slow. */
export const HEAVY_MS = 2000
/** From this many points (series times points, or lines) an answer is big. */
export const HEAVY_POINTS = 50_000

export const isHeavy = (c: ReadCost): boolean => c.ms >= HEAVY_MS || c.points >= HEAVY_POINTS

/** The costs of a panel's reads that are heavy, the slowest first. */
export const heavyOf = (costs: ReadCost[] | undefined): ReadCost[] => (costs ?? []).filter(isHeavy).sort((a, b) => b.ms - a.ms)

/** The seconds of a cost as one decimal ("2.3"). */
export const secondsText = (ms: number): string => (ms / 1000).toFixed(1)

/** One read's cost as a line of the panel's query list: its time, points and series, and how few points a held range left to ask. */
export function queryCostText(t: TFunction, c: ReadCost): string {
  let base = t('dashboards.panel.heavyQuery', { refId: c.refId, seconds: secondsText(c.ms), points: c.points, series: c.series })
  if (c.samples === null) base += ` · ${t('dashboards.panel.samplesUnknown')}`
  else if (c.samples !== undefined) base += ` · ${t('dashboards.panel.samplesRead', { samples: c.samples.toLocaleString('en-US') })}`
  if (c.askedPoints === undefined || c.wholePoints === undefined || c.askedPoints >= c.wholePoints) return base
  return `${base} · ${t('dashboards.panel.incrementalQuery', { asked: c.askedPoints, whole: c.wholePoints })}`
}
