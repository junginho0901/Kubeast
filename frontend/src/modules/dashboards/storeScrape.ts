import { feedsOf, isExpression } from './expressions'
import { parseInterval } from './interval'
import type { Panel } from './model'

/** Scrape intervals by the source a Prometheus query names ('' for none), as /cluster/features lists them (prometheus.scrapeIntervals). */
export type ScrapeIntervals = Readonly<Record<string, string>>

/** The longest scrape interval among the stores a panel's Prometheus queries read; '' where none is set. */
export function panelScrape(panel: Panel, intervals: ScrapeIntervals | undefined): string {
  let longest = ''
  const feeds = feedsOf(panel.queries)
  for (const q of panel.queries ?? []) {
    // an expression reads no store, and a hidden query no expression reads is not sent
    if (isExpression(q) || (q.hide && !feeds.has(q.refId)) || !q.expr?.trim()) continue
    const every = (q.store || 'prometheus') === 'prometheus' ? (intervals?.[q.source ?? ''] ?? '') : ''
    if (every && (!longest || parseInterval(every) > parseInterval(longest))) longest = every
  }
  return longest
}

/**
 * The min step a rate window is worked out from: the store's set interval where the query's own is shorter, since a window
 * holds four scrapes. The step and $__interval keep the query's own, and with no interval set nothing changes.
 */
export function rateMinStep(minStep: string, every: string): string {
  if (!every) return minStep
  try {
    return parseInterval(minStep) < parseInterval(every) ? every : minStep
  } catch {
    return minStep // none written, a variable or no interval: left as the data source reads it
  }
}
