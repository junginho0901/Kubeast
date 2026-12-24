import { useQuery, type UseQueryResult } from '@tanstack/react-query'

import { api } from '@/services/api'
import { isForbiddenError, isMetricsUnavailableError } from '@/services/api/client'
import { failureText } from '@/utils/failureText'
import { useCluster } from '@/contexts/ClusterContext'
import { usePermission } from '@/hooks/usePermission'
import type { EnrichKind, EnrichRead, EnrichTarget } from './kinds'
import { enrichReads, onSelectedCluster } from './kinds'
import { jobFact, jobPods, nodeFact, nodeUsage, podFact, podMetricRow, restartedContainers, type JobFact, type JobPodFact, type NodeFact, type PodFact } from './facts'

// The reads of the alert window's context panel. They go out when the window is open (the panel mounts with it), as the
// person: the server holds each to their keys. The same alert opened again within two minutes asks nothing again; a
// refocused window never asks again; none repeats on a timer.

export const ENRICH_STALE_MS = 120_000
export const LOG_TAIL_LINES = 40

// What one read came to: waiting, its answer, no access (hidden), the object gone, metrics not served, or why not.
export type Part<T> =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'ok'; data: T }
  | { state: 'forbidden' }
  | { state: 'gone' }
  | { state: 'no-metrics' }
  | { state: 'failed'; reason: string }

function part<T, U>(q: UseQueryResult<U>, enabled: boolean, pick: (d: U) => T): Part<T> {
  if (!enabled) return { state: 'idle' }
  if (q.isError) {
    const err = q.error as { response?: { status?: number } } | null
    if (isForbiddenError(err)) return { state: 'forbidden' }
    if (isMetricsUnavailableError(err)) return { state: 'no-metrics' }
    if (err?.response?.status === 404) return { state: 'gone' }
    return { state: 'failed', reason: failureText(q.error) }
  }
  if (q.data === undefined) return { state: 'loading' }
  return { state: 'ok', data: pick(q.data) }
}

export const ENRICH_QUERY_OPTIONS = { staleTime: ENRICH_STALE_MS, gcTime: ENRICH_STALE_MS + 30_000, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false } as const

export interface EnrichReads {
  // the person may read at all (the Pods key); without it nothing is asked and only the fixed words show
  allowed: boolean
  // the alert is of another cluster than the selected one: nothing is read, the panel says so
  otherCluster: boolean
  // the container whose earlier log is read ('' while there is none to read)
  logContainer: string
  pod: Part<PodFact>
  logs: Part<string>
  usage: Part<Record<string, unknown> | null>
  node: Part<NodeFact>
  nodeEvents: Part<unknown[]>
  nodeUsage: Part<{ cpu: string; memory: string } | null>
  job: Part<JobFact>
  jobPods: Part<JobPodFact[]>
}

export interface ReadPlan {
  // the reads that go out now, from the ones the plan of the kind lists: a read waits for what it needs (the Pod
  // before its log, its use and its node) and none goes out for a person who may not read Pods or an alert that names
  // no object
  reads: EnrichRead[]
  // the node read about (the alert's own, or the Pod's) and the container whose earlier log is read
  node: string
  logContainer: string
}

// What is read, from what is known so far. `pod` is the Pod's answer once it came.
export function planReads(kind: EnrichKind, target: EnrichTarget | null, allowed: boolean, pod: PodFact | null, logContainer: string): ReadPlan {
  const none = { reads: [] as EnrichRead[], node: '', logContainer: '' }
  if (!allowed || !target) return none
  const restarted = pod ? restartedContainers(pod) : []
  const chosen = restarted.find((c) => c.name === logContainer)?.name ?? restarted.find((c) => target.kind === 'pod' && c.name === target.container)?.name ?? restarted[0]?.name ?? ''
  const node = target.kind === 'node' ? target.node : pod?.node ?? ''
  const ready: Record<EnrichRead, boolean> = {
    pod: target.kind === 'pod',
    previousLogs: target.kind === 'pod' && chosen !== '',
    podMetrics: target.kind === 'pod' && pod !== null,
    node: node !== '',
    nodeEvents: target.kind === 'node',
    nodeMetrics: target.kind === 'node',
    job: target.kind === 'job',
    jobPods: target.kind === 'job',
  }
  return { reads: enrichReads(kind).filter((r) => ready[r]), node, logContainer: chosen }
}

// logContainer: the container whose earlier log is read; '' lets the first restarted container be it.
export function useEnrichReads(kind: EnrichKind, target: EnrichTarget | null, logContainer: string, alertCluster = ''): EnrichReads {
  const { currentCluster } = useCluster()
  const { has } = usePermission()
  const sameCluster = onSelectedCluster(alertCluster, currentCluster ?? '')
  const allowed = has('resource.pod.read') && target !== null && sameCluster
  const pt = target?.kind === 'pod' ? target : null
  const jt = target?.kind === 'job' ? target : null
  const key = (...rest: unknown[]) => ['alert-enrich', currentCluster, kind, ...rest]

  // the Pod first: what else is read follows from its answer
  const podEnabled = planReads(kind, target, allowed, null, logContainer).reads.includes('pod')
  const podQ = useQuery({ queryKey: key('pod', pt?.namespace, pt?.pod), queryFn: () => api.describePod(pt!.namespace, pt!.pod), enabled: podEnabled, ...ENRICH_QUERY_OPTIONS })
  const pod = part(podQ, podEnabled, podFact)
  const podData = pod.state === 'ok' ? pod.data : null

  const plan = planReads(kind, target, allowed, podData, logContainer)
  const on = (r: EnrichRead) => plan.reads.includes(r)
  const chosen = plan.logContainer
  const nodeName = plan.node
  const logsEnabled = on('previousLogs')
  const logsQ = useQuery({ queryKey: key('logs', pt?.namespace, pt?.pod, chosen), queryFn: () => api.getPodLogs(pt!.namespace, pt!.pod, chosen, LOG_TAIL_LINES, true), enabled: logsEnabled, ...ENRICH_QUERY_OPTIONS })

  const usageEnabled = on('podMetrics')
  const usageQ = useQuery({ queryKey: key('usage', pt?.namespace), queryFn: () => api.getPodMetrics(pt!.namespace, false), enabled: usageEnabled, ...ENRICH_QUERY_OPTIONS })

  const nodeEnabled = on('node')
  const nodeQ = useQuery({ queryKey: key('node', nodeName), queryFn: () => api.describeNode(nodeName), enabled: nodeEnabled, ...ENRICH_QUERY_OPTIONS })
  const nodeEventsEnabled = on('nodeEvents')
  const nodeEventsQ = useQuery({ queryKey: key('node-events', nodeName), queryFn: () => api.getNodeEvents(nodeName), enabled: nodeEventsEnabled, ...ENRICH_QUERY_OPTIONS })
  const nodeUsageEnabled = on('nodeMetrics')
  const nodeUsageQ = useQuery({ queryKey: key('node-usage'), queryFn: () => api.getNodeMetrics(), enabled: nodeUsageEnabled, ...ENRICH_QUERY_OPTIONS })

  const jobEnabled = on('job')
  const jobQ = useQuery({ queryKey: key('job', jt?.namespace, jt?.job), queryFn: () => api.describeJob(jt!.namespace, jt!.job), enabled: jobEnabled, ...ENRICH_QUERY_OPTIONS })
  const jobPodsEnabled = on('jobPods')
  const jobPodsQ = useQuery({ queryKey: key('job-pods', jt?.namespace, jt?.job), queryFn: () => api.getPods(jt!.namespace, `job-name=${jt!.job}`, false, true), enabled: jobPodsEnabled, ...ENRICH_QUERY_OPTIONS })

  return {
    allowed,
    otherCluster: !sameCluster,
    logContainer: chosen,
    pod,
    logs: part(logsQ, logsEnabled, (d) => d),
    usage: part(usageQ, usageEnabled, (d) => podMetricRow(d, pt?.pod ?? '')),
    node: part(nodeQ, nodeEnabled, nodeFact),
    nodeEvents: part(nodeEventsQ, nodeEventsEnabled, (d) => (Array.isArray(d) ? d : [])),
    nodeUsage: part(nodeUsageQ, nodeUsageEnabled, (d) => nodeUsage(d, nodeName)),
    job: part(jobQ, jobEnabled, jobFact),
    jobPods: part(jobPodsQ, jobPodsEnabled, (d) => jobPods(d)),
  }
}
