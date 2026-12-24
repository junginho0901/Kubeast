// Why a panel is empty, from the cluster's scrape targets (GET /prometheus/targets): which targets of the jobs the panel's
// queries name are down and what their last scrape said. The read is made when the person presses the button, once a
// minute at most, and the verdict is a fixed sentence: no model, no value of any series.

export interface Target {
  job: string
  instance: string
  health: string
  last_error?: string
  last_scrape?: string
  scrape_pool?: string
}

export type Verdict =
  // the source lists no targets (remote write, or no Prometheus of its own): nothing to say of scraping
  | { kind: 'noTargets' }
  // the jobs the queries name have no target at all
  | { kind: 'jobMissing'; jobs: string[] }
  // some target is down: up = 0, with the last scrape's error
  | { kind: 'down'; targets: Target[]; more: number }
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

export function diagnose(targets: Target[], exprs: string[]): Verdict {
  if (targets.length === 0) return { kind: 'noTargets' }
  const jobs = jobsOf(exprs)
  const named = jobs.length > 0 ? targets.filter((t) => jobs.includes(t.job)) : targets
  if (jobs.length > 0 && named.length === 0) return { kind: 'jobMissing', jobs }
  const down = named.filter((t) => t.health !== 'up')
  if (down.length > 0) return { kind: 'down', targets: down.slice(0, DOWN_SHOWN), more: Math.max(0, down.length - DOWN_SHOWN) }
  return { kind: 'allUp', jobs: jobs.length > 0 ? jobs : [...new Set(named.map((t) => t.job))].slice(0, DOWN_SHOWN) }
}
