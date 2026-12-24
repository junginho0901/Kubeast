import { classifyDeploymentStatus, computeDeploymentStatus } from './deployments/deploymentHelpers'

/**
 * The summary cards of a browser list and the filter a pressed card makes are one function: a card's number is the rows
 * `matches` says yes to, and the rows kept after the press are the same rows. A second copy would let the number and the
 * rows drift apart.
 */
export interface StateDef<T> {
  /** the value of `?state=` */
  id: string
  matches: (row: T) => boolean
}

/** The rows a card counts (every row for none). */
export function rowsInState<T>(rows: readonly T[], defs: readonly StateDef<T>[], state: string | null): T[] {
  if (!state) return rows.slice()
  const def = defs.find((d) => d.id === state)
  return def ? rows.filter(def.matches) : rows.slice()
}

/** What each card of the list counts, before any state is applied. */
export function stateCounts<T>(rows: readonly T[], defs: readonly StateDef<T>[]): Record<string, number> {
  return Object.fromEntries(defs.map((d) => [d.id, rows.filter(d.matches).length]))
}

export const stateIds = <T>(defs: readonly StateDef<T>[]): string[] => defs.map((d) => d.id)

/** The word k8s-service writes for ReplicaSets, StatefulSets and DaemonSets: Healthy, Idle, Degraded or Unavailable. */
type Worded = { status?: string | null }
function worded(row: Worded): 'healthy' | 'idle' | 'unavailable' | 'degraded' {
  const s = String(row.status || '').toLowerCase()
  if (s.includes('healthy')) return 'healthy'
  if (s.includes('idle')) return 'idle'
  if (s.includes('unavailable')) return 'unavailable'
  return 'degraded'
}
export const WORKLOAD_STATES: readonly StateDef<Worded>[] = (['healthy', 'idle', 'degraded', 'unavailable'] as const).map((id) => ({ id, matches: (row: Worded) => worded(row) === id }))

type DeploymentRow = { status?: string | null; replicas?: number | null; ready_replicas?: number | null; available_replicas?: number | null }
const deploymentBucket = (dep: DeploymentRow) => classifyDeploymentStatus(dep.status || computeDeploymentStatus(dep.replicas || 0, dep.ready_replicas || 0), dep)
export const DEPLOYMENT_STATES: readonly StateDef<DeploymentRow>[] = (['healthy', 'degraded', 'unavailable'] as const).map((id) => ({ id, matches: (row: DeploymentRow) => deploymentBucket(row) === id }))

type JobRow = { status: string }
const jobBucket = (job: JobRow): 'completed' | 'failed' | 'suspended' | 'running' => (job.status === 'Complete' ? 'completed' : job.status === 'Failed' ? 'failed' : job.status === 'Suspended' ? 'suspended' : 'running')
export const JOB_STATES: readonly StateDef<JobRow>[] = (['completed', 'running', 'suspended', 'failed'] as const).map((id) => ({ id, matches: (row: JobRow) => jobBucket(row) === id }))

type CronJobRow = { active?: number | null; suspend?: boolean | null; last_schedule_time?: string | null }
/** A CronJob can be in more than one card: active, suspended and scheduled overlap. */
export const CRONJOB_STATES: readonly StateDef<CronJobRow>[] = [
  { id: 'active', matches: (c) => (c.active || 0) > 0 },
  { id: 'suspended', matches: (c) => !!c.suspend },
  { id: 'scheduled', matches: (c) => !!c.last_schedule_time },
]
