import type { TFunction } from 'i18next'

import type { Backtest } from './backtest'
import { durationText } from './ruleDraft'
import { formatTime } from '../zoneTime'

export const rangeText = (t: TFunction, s: number): string => (s < 86_400 ? t('dashboards.alerts.hours', { count: s / 3600 }) : t('dashboards.alerts.days', { count: s / 86_400 }))

/** What the one past read showed, as lines of words. */
export function backtestLines(t: TFunction, r: Backtest): string[] {
  const lines = [t('dashboards.alerts.btRead', { range: rangeText(t, r.rangeSeconds), step: durationText(r.stepSeconds) })]
  if (r.noData) lines.push(t('dashboards.alerts.btNoData', { time: durationText(Math.round(r.noData.seconds)), count: r.noData.fired }))
  // series the store left out are said before "none": the condition may hold in them
  if (r.seriesBreaching === 0) return [...lines, r.moreSeries > 0 ? t('dashboards.alerts.btNoneCut', { count: r.moreSeries, step: durationText(r.stepSeconds) }) : t('dashboards.alerts.btNone', { step: durationText(r.stepSeconds) })]
  lines.push(t('dashboards.alerts.btFired', { count: r.fired, series: r.seriesBreaching, longest: durationText(Math.round(r.longestSeconds)) }))
  if (r.unclear > 0) lines.push(t('dashboards.alerts.btUnclear', { count: r.unclear, step: durationText(r.stepSeconds) }))
  if (r.moreSeries > 0) lines.push(t('dashboards.alerts.btMore', { count: r.moreSeries }))
  for (const e of r.episodes) {
    const who = Object.entries(e.labels).map(([k, v]) => `${k}=${v}`).join(', ') || '{}'
    lines.push(`${who} · ${formatTime(e.from * 1000)} - ${formatTime(e.to * 1000)}`)
  }
  return lines
}
