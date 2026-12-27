import { describe, expect, it } from 'vitest'

import type { Target } from '../diagnose'
import { targetExprs, targetsNote } from './targetsNote'

// 8-6: what the fix task is told of the scrape targets: counts by the jobs the queries name, the first down target's error.

const t = (job: string, health: string, last_error?: string): Target => ({ job, instance: `${job}-${Math.random()}:9100`, health, ...(last_error ? { last_error } : {}) })

describe('the scrape targets of the jobs a query names', () => {
  it('counts up and down per job named in the queries and gives the first down one\'s error, cut short', () => {
    const targets = [t('api', 'up'), t('api', 'down', 'connection refused'), t('api', 'down', 'x'.repeat(400)), t('db', 'up'), t('other', 'down', 'nope')]
    expect(targetsNote(targets, ['up{job="api"}', 'sum(x{job=~"db|missing"})'])).toEqual([
      { job: 'api', up: 1, down: 2, last_error: 'connection refused' },
      { job: 'db', up: 1, down: 0 },
      { job: 'missing', up: 0, down: 0 },
    ])
    expect(targetsNote([t('api', 'down', 'x'.repeat(400))], ['up{job="api"}'])[0].last_error).toHaveLength(120)
  })

  it('tells nothing for a query that names no job, and holds the target\'s instance of no row', () => {
    expect(targetsNote([t('api', 'down', 'e')], ['rate(x[5m])'])).toEqual([])
    expect(JSON.stringify(targetsNote([t('api', 'down', 'e')], ['up{job="api"}']))).not.toContain(':9100')
  })

  it('says what Prometheus said, address and all: its error text is the one the "Why is this empty" check shows, and the chat\'s tool results hold addresses too', () => {
    const error = 'Get "http://10.244.1.5:9100/metrics": dial tcp 10.244.1.5:9100: connect: connection refused'
    expect(targetsNote([t('api', 'down', error)], ['up{job="api"}'])[0].last_error).toBe(error)
  })

  it('leaves out a job still holding a variable name once the variables are written in, and names no job of a pattern it cannot read', () => {
    expect(targetsNote([t('api', 'down')], ['up{job="$job"}', 'up{job=~"${jobs}"}', 'up{job="api"}'])).toEqual([{ job: 'api', up: 0, down: 1 }])
  })
})

describe('the queries the targets are looked for in', () => {
  const resolve = (qs: { store?: string; expr?: string }[]) => qs.map((q) => ({ ...q, expr: (q.expr ?? '').replace('$job', 'api') }))

  it('are the Prometheus queries as the panel sends them, variables written in', () => {
    const queries = [{ store: 'prometheus', expr: 'up{job="$job"}' }, { store: 'loki', expr: '{job="$job"}' }, { expr: 'rate(x{job="$job"}[5m])' }]
    expect(targetExprs(queries, resolve)).toEqual(['up{job="api"}', 'rate(x{job="api"}[5m])'])
    expect(targetsNote([t('api', 'down', 'refused')], targetExprs(queries, resolve))).toEqual([{ job: 'api', up: 0, down: 1, last_error: 'refused' }])
    // without the writing in, the job is the variable's name and no target is looked for
    expect(targetsNote([t('api', 'down')], targetExprs(queries))).toEqual([])
  })
})

describe('how often the targets of a job are scraped', () => {
  it('is told per job, each interval once', () => {
    const at = (scrape_interval: string): Target => ({ ...t('api', 'up'), scrape_interval })
    expect(targetsNote([at('1m'), at('1m'), t('db', 'up')], ['up{job="api"}', 'up{job="db"}'])).toEqual([
      { job: 'api', up: 2, down: 0, scrape_interval: '1m' },
      { job: 'db', up: 1, down: 0 },
    ])
    expect(targetsNote([at('1m'), at('15s')], ['up{job="api"}'])[0].scrape_interval).toBe('15s, 1m')
  })
})
