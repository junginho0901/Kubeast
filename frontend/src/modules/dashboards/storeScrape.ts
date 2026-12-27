import { parseInterval } from './interval'
import type { Panel } from './model'

/** Scrape intervals by the source a Prometheus query names ('' for none), as /cluster/features lists them (prometheus.scrapeIntervals). */
export type ScrapeIntervals = Readonly<Record<string, string>>

/** The longest scrape interval among the stores a panel's Prometheus queries read; '' where none is set. */
export function panelScrape(panel: Panel, intervals: ScrapeIntervals | undefined): string {
  let longest = ''
  for (const q of panel.queries ?? []) {
    const every = (q.store || 'prometheus') === 'prometheus' ? (intervals?.[q.source ?? ''] ?? '') : ''
    if (every && (!longest || parseInterval(every) > parseInterval(longest))) longest = every
  }
  return longest
}
