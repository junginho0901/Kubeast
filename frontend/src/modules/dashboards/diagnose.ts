// Why a panel is empty, from the cluster's scrape targets (GET /prometheus/targets): which targets of the jobs the panel's
// queries name are down and what their last scrape said. The read is made when the person presses the button, once a
// minute at most, and the verdict is a fixed sentence: no model, no value of any series.

import { exactInterval, parseInterval } from './interval'

export interface Target {
  job: string
  instance: string
  health: string
  last_error?: string
  last_scrape?: string
  scrape_pool?: string
  // how often it is scraped ("1m"); none from `up`, where the targets API is not served
  scrape_interval?: string
}

export interface ShortWindow {
  window: string
  interval: string
  jobs: string[]
}

export type Verdict =
  // the source lists no targets (remote write, or no Prometheus of its own): nothing to say of scraping
  | { kind: 'noTargets' }
  // the jobs the queries name have no target at all
  | { kind: 'jobMissing'; jobs: string[] }
  // some target is down: up = 0, with the last scrape's error. A query that names no job looks at every target, so the one
  // down may be none of its own: the short window is said beside it
  | { kind: 'down'; targets: Target[]; more: number; short?: ShortWindow }
  // the queries take a rate over less than two scrapes of some of those targets: one sample in a window gives no value
  | ({ kind: 'shortWindow' } & ShortWindow)
  // every target of those jobs is up: the metric or its labels are what the query misses
  | { kind: 'allUp'; jobs: string[] }

/** At most this many down targets are listed; the rest are counted. */
export const DOWN_SHOWN = 5

/** The jobs a panel's queries select: job="x", job=~"a|b" (the alternatives of a plain pattern), in order, once each. */
export function jobsOf(exprs: string[]): string[] {
  const out: string[] = []
  for (const e of exprs) {
    for (const m of e.matchAll(/\bjob\s*(=~|=)\s*"([^"]*)"/g)) {
      const names = m[1] === '=' ? [m[2]] : m[2].split('|').filter((n) => /^[\w.:-]+$/.test(n))
      for (const n of names) if (n && !out.includes(n)) out.push(n)
    }
  }
  return out
}

// the functions that need two samples, and the range of the selector inside one (a subquery's [5m:1m] is not one)
const RATE_RANGE = /\b(?:rate|irate|increase|delta|idelta|deriv)\s*\(\s*[^()[\]{}]*(?:\{[^}]*\})?\s*\[([0-9a-z]+)\]/g

const durationOf = (s: string): bigint | null => {
  try {
    return parseInterval(s)
  } catch {
    return null
  }
}

/** The shortest window the queries take a rate over, in nanoseconds; null where they take none. */
export function rateWindow(exprs: string[]): bigint | null {
  let out: bigint | null = null
  for (const e of exprs) {
    // quoted label values can hold any bracket
    for (const m of e.replace(/"(?:[^"\\]|\\.)*"/g, '""').matchAll(RATE_RANGE)) {
      const d = durationOf(m[1])
      if (d !== null && (out === null || d < out)) out = d
    }
  }
  return out
}

/** The rate window against the targets' scrape intervals: null where every one of them fits twice into it. */
function shortWindowOf(targets: Target[], exprs: string[]): ShortWindow | null {
  const window = rateWindow(exprs)
  if (window === null) return null
  const slow = targets.flatMap((t) => {
    const every = t.scrape_interval ? durationOf(t.scrape_interval) : null
    return every !== null && 2n * every > window ? [{ job: t.job, every }] : []
  })
  if (slow.length === 0) return null
  const longest = slow.reduce((a, t) => (t.every > a ? t.every : a), 0n)
  return { window: exactInterval(window), interval: exactInterval(longest), jobs: [...new Set(slow.map((t) => t.job))].slice(0, DOWN_SHOWN) }
}

export function diagnose(targets: Target[], exprs: string[]): Verdict {
  if (targets.length === 0) return { kind: 'noTargets' }
  const jobs = jobsOf(exprs)
  const named = jobs.length > 0 ? targets.filter((t) => jobs.includes(t.job)) : targets
  if (jobs.length > 0 && named.length === 0) return { kind: 'jobMissing', jobs }
  const down = named.filter((t) => t.health !== 'up')
  const short = shortWindowOf(named, exprs)
  if (down.length > 0) return { kind: 'down', targets: down.slice(0, DOWN_SHOWN), more: Math.max(0, down.length - DOWN_SHOWN), ...(jobs.length === 0 && short ? { short } : {}) }
  if (short) return { kind: 'shortWindow', ...short }
  return { kind: 'allUp', jobs: jobs.length > 0 ? jobs : [...new Set(named.map((t) => t.job))].slice(0, DOWN_SHOWN) }
}
