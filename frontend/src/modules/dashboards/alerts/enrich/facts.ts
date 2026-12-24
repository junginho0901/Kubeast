import { cpuMillis, memoryBytes, percentOf } from './quantity'

// What the panel shows, worked out from the reads' answers. Nothing here asks anything: a value an answer does not
// hold is null or absent, and the panel draws no line for it.

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {})
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

export interface EventRow { type: string; reason: string; message: string; count: number; last: string }

// The newest events first, the Warning ones before the Normal ones of the same minute are not reordered: time decides.
export const EVENT_LIMIT = 6

export function recentEvents(events: unknown, limit = EVENT_LIMIT): EventRow[] {
  return list(events)
    .map((e) => ({ type: str(e.type), reason: str(e.reason), message: str(e.message), count: num(e.count) ?? 1, last: str(e.last_timestamp) || str(e.first_timestamp) }))
    .sort((a, b) => Date.parse(b.last || '') - Date.parse(a.last || '') || 0)
    .slice(0, limit)
}

export interface ContainerFact {
  name: string
  ready: boolean
  restarts: number
  // running / waiting / terminated, and why (the kubelet's reason and message)
  state: 'running' | 'waiting' | 'terminated' | 'unknown'
  reason: string
  message: string
  // the end before the last restart
  lastExitCode: number | null
  lastReason: string
  lastFinishedAt: string
  requestCpu: number | null
  requestMemory: number | null
  limitCpu: number | null
  limitMemory: number | null
}

export interface PodFact {
  name: string
  node: string
  phase: string
  containers: ContainerFact[]
  events: EventRow[]
  // how many events the answer held before the newest EVENT_LIMIT were kept
  eventsTotal: number
  eventsError: string
}

export function podFact(d: unknown): PodFact {
  const pod = obj(d)
  return {
    name: str(pod.name),
    node: str(pod.node_name),
    phase: str(pod.phase),
    containers: list(pod.containers).map((c) => {
      const state = obj(c.state)
      const last = obj(obj(c.last_state).terminated)
      const resources = obj(c.resources)
      const requests = obj(resources.requests)
      const limits = obj(resources.limits)
      const waiting = obj(state.waiting)
      const terminated = obj(state.terminated)
      const kind = state.waiting ? 'waiting' : state.terminated ? 'terminated' : state.running ? 'running' : 'unknown'
      return {
        name: str(c.name),
        ready: c.ready === true,
        restarts: num(c.restart_count) ?? 0,
        state: kind,
        reason: str(waiting.reason) || str(terminated.reason),
        message: str(waiting.message) || str(terminated.message),
        lastExitCode: num(last.exit_code),
        lastReason: str(last.reason),
        lastFinishedAt: str(last.finished_at),
        requestCpu: cpuMillis(requests.cpu),
        requestMemory: memoryBytes(requests.memory),
        limitCpu: cpuMillis(limits.cpu),
        limitMemory: memoryBytes(limits.memory),
      } satisfies ContainerFact
    }),
    events: recentEvents(pod.events),
    eventsTotal: list(pod.events).length,
    eventsError: str(pod.events_error),
  }
}

// The container the alert is about: the one its labels name, else the first that restarted or waits, else the first.
export function aboutContainer(pod: PodFact, label: string): ContainerFact | null {
  return pod.containers.find((c) => c.name === label) ?? pod.containers.find((c) => c.restarts > 0 || c.state === 'waiting') ?? pod.containers[0] ?? null
}

// The containers whose logs from before the last restart exist: they restarted.
export function restartedContainers(pod: PodFact): ContainerFact[] {
  return pod.containers.filter((c) => c.restarts > 0)
}

export interface UsageRow {
  resource: 'cpu' | 'memory'
  // the pod's use now, its requests and limits summed over the containers (null: not known or not set)
  used: number | null
  request: number | null
  limit: number | null
  percentOfLimit: number | null
  percentOfRequest: number | null
}

function sum(values: (number | null)[]): number | null {
  if (values.length === 0 || values.some((v) => v === null)) return null
  return (values as number[]).reduce((a, b) => a + b, 0)
}

// The pod's use against its requests and limits. metrics: the row of the pod in the metrics answer (cpu "12m", memory
// "34Mi"); a pod with a container that has no limit has no limit.
export function usageRows(pod: PodFact, metrics: unknown): UsageRow[] {
  const row = obj(metrics)
  const usedCpu = cpuMillis(row.cpu)
  const usedMemory = memoryBytes(row.memory)
  const mk = (resource: 'cpu' | 'memory', used: number | null, request: number | null, limit: number | null): UsageRow => ({
    resource, used, request, limit, percentOfLimit: percentOf(used, limit), percentOfRequest: percentOf(used, request),
  })
  return [
    mk('cpu', usedCpu, sum(pod.containers.map((c) => c.requestCpu)), sum(pod.containers.map((c) => c.limitCpu))),
    mk('memory', usedMemory, sum(pod.containers.map((c) => c.requestMemory)), sum(pod.containers.map((c) => c.limitMemory))),
  ]
}

export interface UsageBar { usedPct: number; requestPct: number | null; limitPct: number | null }

// The use as a bar with a line at the request and one at the limit, from the values the row already holds (no read of
// its own). The bar's end is the largest of the use, the request and the limit; a row with no use, or with neither
// a request nor a limit, has no bar and no line is drawn.
export function usageBar(row: UsageRow): UsageBar | null {
  if (row.used === null || (row.request === null && row.limit === null)) return null
  const end = Math.max(row.used, row.request ?? 0, row.limit ?? 0)
  if (!(end > 0)) return null
  const pct = (v: number | null) => (v === null ? null : Math.round((v / end) * 1000) / 10)
  return { usedPct: pct(row.used) as number, requestPct: pct(row.request), limitPct: pct(row.limit) }
}

export interface NodeFact {
  name: string
  status: string
  conditions: { type: string; status: string; reason: string; message: string }[]
  // the node's cpu and memory allocation rows as the node view prints them ("1200m (30%)")
  allocated: { resource: string; requests: string; limits: string }[]
  allocatedError: string
}

export function nodeFact(d: unknown): NodeFact {
  const node = obj(d)
  return {
    name: str(node.name),
    status: str(node.status),
    conditions: list(node.conditions).map((c) => ({ type: str(c.type), status: str(c.status), reason: str(c.reason), message: str(c.message) })),
    allocated: list(node.allocated_resources)
      .filter((r) => r.resource === 'cpu' || r.resource === 'memory')
      .map((r) => ({ resource: str(r.resource), requests: str(r.requests), limits: str(r.limits) })),
    allocatedError: str(node.allocated_error),
  }
}

// The node's use now from the node metrics answer (a list; the row is the node's by name).
export function nodeUsage(metrics: unknown, name: string): { cpu: string; memory: string } | null {
  const row = list(metrics).find((r) => r.name === name)
  if (!row) return null
  const cpu = str(row.cpu_percent)
  const memory = str(row.memory_percent)
  return cpu || memory ? { cpu, memory } : null
}

// The condition that makes a node not ready: Ready not True, else the first pressure that is True.
export function nodeProblem(node: NodeFact): { type: string; status: string; reason: string; message: string } | null {
  const ready = node.conditions.find((c) => c.type === 'Ready')
  if (ready && ready.status !== 'True') return ready
  return node.conditions.find((c) => c.type !== 'Ready' && c.status === 'True') ?? null
}

export interface JobFact {
  name: string
  failed: number
  succeeded: number
  active: number
  backoffLimit: number | null
  failure: { reason: string; message: string } | null
  events: EventRow[]
  eventsTotal: number
  eventsError: string
}

export function jobFact(d: unknown): JobFact {
  const job = obj(d)
  const failed = list(job.conditions).find((c) => c.type === 'Failed' && c.status === 'True')
  return {
    name: str(job.name),
    failed: num(job.failed) ?? 0,
    succeeded: num(job.succeeded) ?? 0,
    active: num(job.active) ?? 0,
    backoffLimit: num(job.backoff_limit),
    failure: failed ? { reason: str(failed.reason), message: str(failed.message) } : null,
    events: recentEvents(job.events),
    eventsTotal: list(job.events).length,
    eventsError: str(job.events_error),
  }
}

// The pods of the job, newest first: what each did last (the pods answer of the job's own label).
export interface JobPodFact { name: string; status: string; restarts: number }
export function jobPods(d: unknown, limit = 5): JobPodFact[] {
  return list(d)
    .sort((a, b) => Date.parse(str(b.created_at)) - Date.parse(str(a.created_at)) || 0)
    .slice(0, limit)
    .map((p) => ({ name: str(p.name), status: str(p.status), restarts: num(p.restart_count) ?? 0 }))
}

// The metrics row of a pod by its name; the namespace's answer lists every pod there.
export function podMetricRow(metrics: unknown, pod: string): Obj | null {
  return list(metrics).find((r) => r.name === pod) ?? null
}
