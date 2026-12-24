// Which panel kinds suit an answer, best first, from the shape of the answer alone: how many series, one value or many
// points, the range the values fall in. It reads frames already read for the panel on screen and asks the store
// nothing, so a candidate is never a query of its own. The editor draws the list; the floating chat is told the shape.

import type { Frame } from '../../queries'
import { CANDLE_SAMPLES, MIN_CANDLES } from '../../panels/xy'

export type SuggestedKind = 'timeseries' | 'stat' | 'gauge' | 'bargauge' | 'table' | 'logs' | 'traces' | 'heatmap' | 'histogram' | 'barchart' | 'piechart' | 'state-timeline' | 'status-history' | 'trend' | 'xychart' | 'candlestick' | 'datagrid' | 'boxplot' | 'hostmap' | 'flamegraph' | 'geomap'

export interface ResultShape {
  // what the answer is made of: numbers (series), log lines or traces
  data: 'numbers' | 'logs' | 'traces'
  series: number
  // one value per series (an instant query, or a range with one point) or a run of points
  instant: boolean
  // points of the longest series
  points: number
  min: number | null
  max: number | null
  // every value of every series is whole numbers 0 or 1 (an up metric, a switch)
  binary: boolean
  // more series than the panels draw without folding
  many: boolean
  // every series carries a `le` label: the answer is a Prometheus histogram's buckets
  buckets: boolean
  // no value is below 0 (the shares of a whole)
  nonNegative: boolean
  // every series names a stack (a `stack` label, or a name written a;b;c): a flame graph reads them
  stacks?: boolean
  // every series names its place (lat and lon labels): a geomap reads them
  geo?: boolean
}

export interface KindSuggestion {
  kind: SuggestedKind
  // dashboards.suggest.reason.<reason>
  reason: string
}

// the series a time series panel draws legibly; past it a table or bars read better
export const MANY_SERIES = 12

/** The shape of numeric frames: the part of the answer the suggestion reads, never a value to show. */
export function shapeOfFrames(frames: readonly (Pick<Frame, 'values'> & Partial<Pick<Frame, 'name' | 'labels'>>)[], opts: { instant?: boolean } = {}): ResultShape {
  let min: number | null = null
  let max: number | null = null
  let points = 0
  let binary = true
  let seen = false
  for (const f of frames) {
    points = Math.max(points, f.values.length)
    for (const v of f.values) {
      if (v === null || !Number.isFinite(v)) continue
      seen = true
      min = min === null ? v : Math.min(min, v)
      max = max === null ? v : Math.max(max, v)
      if (v !== 0 && v !== 1) binary = false
    }
  }
  return {
    data: 'numbers',
    series: frames.length,
    instant: opts.instant ?? points <= 1,
    points,
    min,
    max,
    binary: seen && binary,
    many: frames.length > MANY_SERIES,
    buckets: frames.length > 1 && frames.every((f) => f.labels?.le !== undefined),
    nonNegative: seen && min !== null && min >= 0,
    stacks: frames.length > 0 && frames.every((f) => (f.labels?.stack ?? '') !== '' || (f.name?.includes(';') ?? false)),
    geo: frames.length > 0 && frames.every((f) => hasPlace(f.labels)),
  }
}

const hasPlace = (l: Record<string, string> | undefined): boolean => !!l && ['lat', 'latitude'].some((k) => l[k] !== undefined) && ['lon', 'lng', 'long', 'longitude'].some((k) => l[k] !== undefined)

const bounded = (s: ResultShape) => s.min !== null && s.max !== null && ((s.min >= 0 && s.max <= 1) || (s.min >= 0 && s.max <= 100))

// A distribution (a spread of the values over time) reads from ten points on.
const SPREAD_POINTS = 10
// the fewest points an answer needs for one measure to be read against another, or one series cut into candles
const MIN_PAIRED_POINTS = 8
const MIN_CANDLE_POINTS = MIN_CANDLES * CANDLE_SAMPLES

/** The kinds that suit the shape, best first. Never empty for an answer that has data. */
export function suggestKinds(s: ResultShape): KindSuggestion[] {
  const list = baseKinds(s)
  if (s.data !== 'numbers' || s.series === 0) return list
  // series that name a stack or a place are those kinds' answer, ahead of every other
  if (s.stacks) return [{ kind: 'flamegraph', reason: 'stacksOfMany' }, ...list]
  if (s.geo) return [{ kind: 'geomap', reason: 'placesOfMany' }, ...list]
  // `le` series over time are a distribution already: a heatmap shows how it moves, ahead of every line
  if (s.buckets && !s.instant) return [{ kind: 'heatmap', reason: 'latencyBuckets' }, ...list]
  if (s.instant && s.series > 1) {
    const more: KindSuggestion[] = [{ kind: 'barchart', reason: 'compareBars' }]
    if (s.nonNegative && !s.many) more.push({ kind: 'piechart', reason: 'shareOfTotal' })
    return [...list, ...more]
  }
  const withStates = withStateKinds(s, list)
  // a list that already gained a state, paired or candle kind is left as that rule made it
  if (withStates === list && !s.instant && s.points >= SPREAD_POINTS) return [...list, { kind: 'histogram', reason: 'valueSpread' }]
  return withStates
}

// States, paired measures and candles are only offered for series over time; a list that already holds one is left alone.
function withStateKinds(s: ResultShape, list: KindSuggestion[]): KindSuggestion[] {
  if (s.instant) return list
  if (s.binary) {
    return [{ kind: 'state-timeline', reason: 'stateOverTime' }, ...(s.series > 1 ? [{ kind: 'status-history' as const, reason: 'stateCells' }] : []), ...list]
  }
  if (s.series >= 2 && !s.many && s.points >= MIN_PAIRED_POINTS) return [...list, { kind: 'xychart', reason: 'twoMeasures' }, { kind: 'trend', reason: 'againstAnother' }]
  if (s.series === 1 && s.points >= MIN_CANDLE_POINTS) return [...list, { kind: 'candlestick', reason: 'openCloseHighLow' }]
  return list
}

function baseKinds(s: ResultShape): KindSuggestion[] {
  if (s.data === 'logs') return [{ kind: 'logs', reason: 'logs' }, { kind: 'table', reason: 'linesAsRows' }]
  if (s.data === 'traces') return [{ kind: 'traces', reason: 'traces' }, { kind: 'table', reason: 'tracesAsRows' }]
  if (s.series === 0) return []
  if (s.series === 1) {
    if (s.instant) {
      return bounded(s)
        ? [{ kind: 'gauge', reason: 'oneBoundedValue' }, { kind: 'stat', reason: 'oneValue' }, { kind: 'table', reason: 'asRows' }]
        : [{ kind: 'stat', reason: 'oneValue' }, { kind: 'gauge', reason: 'oneValueGauge' }, { kind: 'table', reason: 'asRows' }]
    }
    return [{ kind: 'timeseries', reason: 'oneOverTime' }, { kind: 'stat', reason: 'lastOfOne' }, { kind: 'gauge', reason: 'lastOfOneGauge' }, { kind: 'table', reason: 'asRows' }]
  }
  if (s.instant) {
    return s.many
      ? [{ kind: 'table', reason: 'manyValues' }, { kind: 'bargauge', reason: 'compareValues' }, { kind: 'datagrid', reason: 'gridOfMany' }, { kind: 'hostmap', reason: 'cellsOfMany' }]
      : [{ kind: 'bargauge', reason: 'compareValues' }, { kind: 'table', reason: 'asRows' }, { kind: 'stat', reason: 'valuesAsStats' }]
  }
  if (s.many) return [{ kind: 'table', reason: 'manySeries' }, { kind: 'bargauge', reason: 'compareLast' }, { kind: 'timeseries', reason: 'manyOverTime' }, { kind: 'datagrid', reason: 'gridOfMany' }, { kind: 'boxplot', reason: 'spreadOfMany' }]
  return [{ kind: 'timeseries', reason: 'manyOverTime' }, { kind: 'bargauge', reason: 'compareLast' }, { kind: 'table', reason: 'asRows' }]
}

/** What the floating chat is told about why: the shape, not a value. */
export function shapeLayer(s: ResultShape): Record<string, unknown> {
  return { data: s.data, series: s.series, instant: s.instant, points: s.points, many: s.many, binary: s.binary }
}
