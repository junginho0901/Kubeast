import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CRONJOB_STATES, DEPLOYMENT_STATES, JOB_STATES, WORKLOAD_STATES, rowsInState, stateCounts, stateIds } from './stateCards'
import { jobSummary } from './jobs/jobHelpers'

// A card's number and the rows left after pressing it come from one function, so they cannot differ.

describe('a pressed card keeps the rows its number counted', () => {
  const deployments = [
    { status: 'Healthy', replicas: 3, ready_replicas: 3, available_replicas: 3 },
    { status: 'Available', replicas: 2, ready_replicas: 2, available_replicas: 2 },
    { status: 'Degraded', replicas: 3, ready_replicas: 1, available_replicas: 1 },
    { status: 'Available', replicas: 2, ready_replicas: 0, available_replicas: 0 },
    { status: 'Failed', replicas: 1, ready_replicas: 0, available_replicas: 0 },
    { status: '', replicas: 2, ready_replicas: 2, available_replicas: 2 },
  ]

  it('Deployments: each card counts what its filter keeps; the cards add up to the rows', () => {
    const counts = stateCounts(deployments, DEPLOYMENT_STATES)
    for (const id of stateIds(DEPLOYMENT_STATES)) expect(rowsInState(deployments, DEPLOYMENT_STATES, id)).toHaveLength(counts[id])
    expect(counts.healthy + counts.degraded + counts.unavailable).toBe(deployments.length)
    // Available with no replica available is Unavailable whatever the status text says
    expect(counts.unavailable).toBe(2)
  })

  it('StatefulSets, DaemonSets and ReplicaSets: the four words, every row in one card', () => {
    const rows = ['Healthy', 'Idle', 'Degraded', 'Unavailable', 'Healthy', 'something else', '', null].map((status) => ({ status }))
    const counts = stateCounts(rows, WORKLOAD_STATES)
    for (const id of stateIds(WORKLOAD_STATES)) expect(rowsInState(rows, WORKLOAD_STATES, id)).toHaveLength(counts[id])
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(rows.length)
    expect(counts).toEqual({ healthy: 2, idle: 1, degraded: 4, unavailable: 1 })
  })

  it('Jobs: the cards are the Jobs list\'s own summary, and a state not Complete, Failed or Suspended is Running', () => {
    const rows = ['Complete', 'Failed', 'Suspended', 'Running', 'FailureTarget', 'Complete'].map((status) => ({ status }))
    const counts = stateCounts(rows, JOB_STATES)
    const summary = jobSummary(rows)
    expect(counts).toEqual({ completed: summary.completed, running: summary.running, suspended: summary.suspended, failed: summary.failed })
    for (const id of stateIds(JOB_STATES)) expect(rowsInState(rows, JOB_STATES, id)).toHaveLength(counts[id])
  })

  it('CronJobs: a row can be in more than one card, and each press keeps all of its rows', () => {
    const rows = [
      { active: 1, suspend: false, last_schedule_time: '2026-12-20T00:00:00Z' },
      { active: 0, suspend: true, last_schedule_time: '2026-12-19T00:00:00Z' },
      { active: 0, suspend: false, last_schedule_time: null },
      { active: 2, suspend: true, last_schedule_time: null },
    ]
    const counts = stateCounts(rows, CRONJOB_STATES)
    expect(counts).toEqual({ active: 2, suspended: 2, scheduled: 2 })
    for (const id of stateIds(CRONJOB_STATES)) expect(rowsInState(rows, CRONJOB_STATES, id)).toHaveLength(counts[id])
  })

  it('no state, or a state the list has no card for, keeps every row', () => {
    expect(rowsInState(deployments, DEPLOYMENT_STATES, null)).toHaveLength(deployments.length)
    expect(rowsInState(deployments, DEPLOYMENT_STATES, 'bogus')).toHaveLength(deployments.length)
  })
})

describe('the seven screens', () => {
  const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8')
  const BROWSER = ['Deployments', 'StatefulSets', 'DaemonSets', 'ReplicaSets', 'Jobs', 'CronJobs']

  for (const name of BROWSER) {
    it(`${name}: the cards are pressable, count and filter through the shared function, and a pressed card goes back to page 1`, () => {
      const s = read(`${name}.tsx`)
      expect(s).toContain('<StatCards')
      expect(s).toContain('stateCounts(')
      expect(s).toContain('rowsInState(')
      expect(s).toContain('useStateParam(')
      // the old per-screen counting loops are gone: a second copy is how a number and its rows drift apart
      expect(s).not.toMatch(/\.includes\('healthy'\)\) healthy \+= 1/)
      expect(s).not.toMatch(/if \(\(cronjob\.active \|\| 0\) > 0\) active \+= 1/)
      expect(s).toMatch(/setCurrentPage\(1\)\n {2}\}, \[[^\]]*\bstateFilter\b[^\]]*\]/)
    })
  }

  it('Pods: the cards are pressable and the server filters by the state with the same function that counted', () => {
    const s = read('Pods.tsx')
    expect(s).toContain('<StatCards')
    expect(s).toContain('state: stateFilter ?? undefined')
    // the server counts the cards over the same search and label selector the page asks with, so the numbers follow them
    expect(s).toContain('q: search || undefined')
    expect(s).toContain('label_selector: labelSelector || undefined')
    // a server that does not filter by several namespaces counted every namespace: no number is shown as a fact
    expect(s).toContain('const n = (v: number) => (countsTheChoice ? v : NOT_COUNTED)')
  })
})
