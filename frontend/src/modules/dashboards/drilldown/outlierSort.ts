// Metrics by outlier: the metrics where one series sits away from the rest of its metric come first. It looks only at
// the metrics the store's TSDB status names as its heaviest by series (what "Why heavy" reads), at most OUTLIER_METRICS,
// in one instant query that keeps OUTLIER_SERIES of each, and judges each metric with the analyses' own outliers().

import { outliers, MIN_GROUP, type Outlier } from '../ai/analysis/outlier'
import { median } from '../ai/analysis/types'
import type { InstantAnswer } from '../api'
import { METRIC_NAME } from '../explore/completion'
import { isCounterName } from './model'

export const OUTLIER_METRICS = 10
// with OUTLIER_METRICS, the 200 series an instant answer keeps
export const OUTLIER_SERIES = 20
export const METRIC_TAG = 'kubeast_metric'

/** A counter is read as its 5 minute rate; a histogram's buckets as the rate of the +Inf bucket, its requests. */
function valueOf(name: string): string {
  if (name.endsWith('_bucket')) return `rate(${name}{le="+Inf"}[5m])`
  return isCounterName(name) ? `rate(${name}[5m])` : name
}

/** The names looked at: valid metric names of the list, at most OUTLIER_METRICS. */
export const outlierNames = (names: readonly string[]): string[] => names.filter((n) => METRIC_NAME.test(n)).slice(0, OUTLIER_METRICS)

/** One query for all of them: each metric's largest series, tagged with its name (a rate drops __name__). */
export function outlierQuery(names: readonly string[]): string {
  return names.map((n) => `label_replace(topk(${OUTLIER_SERIES}, ${valueOf(n)}), "${METRIC_TAG}", "${n}", "", "")`).join(' or ')
}

export interface MetricOutliers {
  name: string
  // the series of the answer that were judged
  series: number
  outliers: Outlier[]
  // the largest |score|, 0 without an outlier
  score: number
  // fewer series than an outlier needs
  tooFew: boolean
  // most series hold one value and these do not (the median absolute deviation is 0, so outliers() has none)
  differ?: { count: number; series: string }
}

// a difference below this share of the usual value is not one: a rate's jitter, and for a gauge only a float's last
// digits (a gauge may hold a Unix time, where days are a small share)
const SAME_RATE = 0.001
const SAME_GAUGE = 1e-9

/** Where most of the group holds one value (the MAD is within `within` of it): the series off that value, and how
 * far the furthest is in units of the mean deviation (Iglewicz and Hoaglin's modified z for a MAD of 0), comparable with
 * the score of outliers(). Undefined where the group is spread, which outliers() judges. */
function offTheUsual(group: { name: string; values: number[] }[], within: number):{ differ: MetricOutliers['differ']; score: number } | undefined {
  if (group.length < MIN_GROUP) return undefined
  const values = group.map((s) => ({ name: s.name, value: s.values[0] })).filter((s) => Number.isFinite(s.value))
  const mid = median(values.map((s) => s.value))
  const same = Math.abs(mid) * within
  if (median(values.map((s) => Math.abs(s.value - mid))) > same) return undefined
  const away = values.map((s) => ({ name: s.name, by: Math.abs(s.value - mid) <= same ? 0 : Math.abs(s.value - mid) }))
  const off = away.filter((s) => s.by > 0).sort((a, b) => b.by - a.by)
  if (off.length === 0) return { differ: undefined, score: 0 }
  const meanAway = away.reduce((sum, s) => sum + s.by, 0) / away.length
  return { differ: { count: off.length, series: off[0].name }, score: off[0].by / (1.253314 * meanAway) }
}

const seriesName = (labels: Record<string, string>): string =>
  Object.entries(labels).filter(([k]) => k !== '__name__' && k !== METRIC_TAG && k !== 'le').sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}="${v}"`).join(', ')

/** The metrics with an outlier first, the furthest first; the others keep the order they were named in. */
export function rankByOutlier(names: readonly string[], results: NonNullable<InstantAnswer['results']>): MetricOutliers[] {
  const rows = names.map((name): MetricOutliers => {
    const group = results
      .filter((r) => r.metric?.[METRIC_TAG] === name && typeof r.value === 'number')
      .map((r) => ({ name: seriesName(r.metric ?? {}), times: [0], values: [r.value as number] }))
    // a counter's name is read as its rate (valueOf)
    const usual = offTheUsual(group, isCounterName(name) ? SAME_RATE : SAME_GAUGE)
    const found = usual ? [] : outliers(group)
    return { name, series: group.length, outliers: found, score: usual?.score ?? (found.length > 0 ? Math.abs(found[0].score) : 0), tooFew: group.length < MIN_GROUP, differ: usual?.differ }
  })
  // furthest first; a stable sort keeps the rest as named
  return rows.sort((a, b) => b.score - a.score)
}
