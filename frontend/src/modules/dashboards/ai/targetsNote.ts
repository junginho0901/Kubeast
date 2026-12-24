// What the check of a query's scrape targets (diagnose.ts, GET /prometheus/targets) tells the fix task (S8 8-6): per job the
// query names (the query as the panel sends it, its variables written in, as the screen's "Why is this empty" reads it), how
// many targets are up and down and the last scrape's error of the first down one, cut short. Counts and the words the check
// already shows the person, no value of any series. The error is Prometheus's own text and may name the target's address
// (`dial tcp 10.0.0.5:9100: connection refused`), as the tool results the chat and the investigations send hold pod and node
// addresses: the model's redaction (REDACTION_*) has no rule for an address, so none is cut here either.

import { jobsOf, type Target } from '../diagnose'

export type TargetsNote = {
  job: string
  up: number
  down: number
  last_error?: string
}

const ERROR_CHARS = 120
export const TARGET_JOBS = 20

/** The Prometheus queries' text as the panel sends it (variables written in): the editor's queries through the panel's own resolver. */
export function targetExprs<Q extends { store?: string; expr?: string; hide?: boolean }>(queries: readonly Q[], resolve?: (queries: Q[]) => Q[]): string[] {
  const own = queries.filter((q) => (q.store || 'prometheus') === 'prometheus')
  return (resolve ? resolve(own) : own).map((q) => q.expr ?? '')
}

/**
 * The per-job counts for the jobs the queries name; a job with no target at all is `up: 0, down: 0`. No job in a query: none.
 * A job still holding a variable name after the variables were written in (`$job`) is no job of the cluster and is left out,
 * so the model is never told a target is missing that nobody looked for.
 */
export function targetsNote(targets: readonly Target[], exprs: readonly string[]): TargetsNote[] {
  return jobsOf([...exprs]).filter((job) => !/[$[]/.test(job)).slice(0, TARGET_JOBS).map((job) => {
    const of = targets.filter((t) => t.job === job)
    const down = of.filter((t) => t.health !== 'up')
    const error = down.find((t) => t.last_error)?.last_error
    return { job, up: of.length - down.length, down: down.length, ...(error ? { last_error: error.slice(0, ERROR_CHARS) } : {}) }
  })
}
