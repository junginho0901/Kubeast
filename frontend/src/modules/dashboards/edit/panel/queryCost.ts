// The size line of a query card: what a read is expected to bring, worked out from what the card already holds (its step and
// series from the last read, else the points it may ask for). It sends nothing: no query is made to know it.
// (readCost.ts is the other way round: what a read that was made cost.)

import type { TFunction } from 'i18next'

import type { Query } from '../../model'
import { POINTS_CEILING, readSize, withStoreSamples, type ReadSize } from '../../queryOptions'
import type { CardStatus } from './readModes'
import { NUMERIC_KINDS, isLogQLMetric, isTraceQLMetrics } from '../../queries'
import { isLogsQLStats } from '../../logsql'

/** The expected size of one query card's read; null for a query that is not a read of numbers from the metrics store. */
export function queryCostOf(q: Query, status: CardStatus | undefined, rangeSec: number, points: number | undefined): ReadSize | null {
  const store = q.store || 'prometheus'
  if (store !== 'prometheus') return null
  const instant = !!q.instant || status?.instant === true
  if (instant) return readSize({ rangeSec, instant: true, series: status?.series })
  if (status?.stepSec !== undefined && rangeSec > 0) return withStoreSamples(readSize({ rangeSec, stepSec: status.stepSec, series: status.series }), status.samples)
  if (points !== undefined && points > 0) return { points, heavy: points > POINTS_CEILING }
  return null
}

/** What the editor's AI layer tells of a query's expected read: numbers and "heavy", no value read from a store. */
export function costLayer(size: ReadSize | null): { cost?: { points: number; samples?: number; from_store?: true; heavy: boolean } } {
  if (!size) return {}
  return { cost: { points: size.points, ...(size.samples !== undefined ? { samples: size.samples } : {}), ...(size.fromStore ? { from_store: true as const } : {}), heavy: size.heavy } }
}

/**
 * Whether max data points does anything for these queries: a metrics query asks that many points of a series, and a log or trace
 * query does only as a metrics query, which is when the panel kind draws numbers. Log lines and trace searches ignore it.
 */
export function takesPoints(queries: readonly Query[], kind: string): boolean {
  return queries.some((q) => {
    if (q.hide) return false
    const store = q.store || 'prometheus'
    if (store === 'prometheus') return true
    if (!NUMERIC_KINDS.includes(kind)) return false
    const expr = q.expr ?? ''
    if (store === 'tempo') return isTraceQLMetrics(expr)
    if (store === 'loki') return isLogQLMetric(expr)
    if (store === 'victorialogs') return isLogsQLStats(expr)
    return false
  })
}

/** The line a card shows: the samples when the series are known, else the points one series may hold; "heavy" says it too. */
export function costText(t: TFunction, size: ReadSize): string {
  const base = size.fromStore
    ? t('dashboards.edit.wb.costStore', { series: size.series ?? 0, points: size.points, samples: size.samples })
    : size.samples !== undefined
      ? t('dashboards.edit.wb.costSamples', { series: size.series, points: size.points, samples: size.samples })
      : t('dashboards.edit.wb.costPoints', { count: size.points })
  return size.heavy ? `${base} · ${t('dashboards.edit.wb.costHeavy')}` : base
}
