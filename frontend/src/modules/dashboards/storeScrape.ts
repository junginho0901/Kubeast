import { feedsOf, isExpression } from './expressions'
import { parseInterval } from './interval'
import type { Panel } from './model'
import { interpolate, type Scope } from './variables'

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
export function rateMinStep(minStep: string, every: string, stands = minStep): string {
  // stands: the duration the min step comes to, where it is written as $__interval
  if (!every) return minStep
  try {
    return parseInterval(stands) < parseInterval(every) ? every : minStep
  } catch {
    return minStep // none written or $__rate_interval: left as the data source reads it
  }
}

/** The min step variables the data source works out itself. */
const BUILT_IN_STEPS = ['$__interval', '${__interval}', '$__rate_interval', '${__rate_interval}']

/**
 * A query's min step as it is read: as written where the data source reads it, a dashboard variable as the value chosen,
 * and '' (no min step) for any other text, which would make $__rate_interval 0s.
 */
export function readMinStep(written: string, scope: Scope): string {
  if (written === '' || BUILT_IN_STEPS.includes(written) || isInterval(written)) return written
  if (/\$\{?__/.test(written)) return ''
  const value = interpolate(written, scope, false).text
  return isInterval(value) ? value : ''
}

function isInterval(text: string): boolean {
  try {
    parseInterval(text)
    return true
  } catch {
    return false
  }
}
