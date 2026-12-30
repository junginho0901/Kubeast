// What a followed log's address and messages are: one pod's (`logs/stream`) or a workload's pods merged
// (`workloads/{kind}/{name}/logs/stream`, k8s-service WorkloadLogsSSE). Pure, so the view's hook is a thin loop.

export interface StreamTarget {
  namespace: string
  /** One pod's log. */
  pod?: string
  /** Or a workload's pods together. */
  workload?: { kind: string; name: string }
  container: string
  tailLines: number
  /** Only the lines of the last this many seconds; 0 = all. */
  sinceSeconds: number
  /** The pods of a workload to follow; none = the server's choice (at most 10, those not Ready first). */
  pods?: string[]
  /** The cluster the stream reads (EventSource bypasses the axios interceptor). */
  clusterId?: string
}

export const WORKLOAD_LOG_KINDS = ['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Job', 'CronJob']

export function streamUrl(t: StreamTarget): string {
  const base = t.workload
    ? `/api/v1/cluster/namespaces/${encodeURIComponent(t.namespace)}/workloads/${encodeURIComponent(t.workload.kind)}/${encodeURIComponent(t.workload.name)}/logs/stream`
    : `/api/v1/cluster/namespaces/${encodeURIComponent(t.namespace)}/pods/${encodeURIComponent(t.pod ?? '')}/logs/stream`
  const q = [`container=${encodeURIComponent(t.container)}`, `tail_lines=${t.tailLines}`]
  if (t.sinceSeconds > 0) q.push(`since_seconds=${t.sinceSeconds}`)
  if (t.workload && t.pods && t.pods.length > 0) q.push(`pods=${t.pods.map(encodeURIComponent).join(',')}`)
  if (t.clusterId) q.push(`cluster=${encodeURIComponent(t.clusterId)}`)
  return `${base}?${q.join('&')}`
}

export interface StreamLine {
  /** Index into the pod names of a merged stream; 0 for one pod's. */
  pod: number
  stamp: string
  text: string
}

const STAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/

/** One pod's message: the kubelet's stamp, a space and the text; a line with no stamp is all text. */
export function parseSingle(data: string): StreamLine {
  const at = data.indexOf(' ')
  if (at > 0 && STAMP.test(data.slice(0, at))) return { pod: 0, stamp: data.slice(0, at), text: data.slice(at + 1) }
  return { pod: 0, stamp: '-', text: data }
}

/** A merged stream's message: `<pod index> <place> <stamp or -> <text>`; null for one that is not that. */
export function parseMerged(data: string): StreamLine | null {
  const m = /^(\d+) (\d+) (\S+) ([\s\S]*)$/.exec(data)
  if (!m) return null
  return { pod: Number(m[1]), stamp: m[3], text: m[4] }
}

export interface PodNames {
  pods: Array<{ i: number; name: string }>
  total: number
  /** Every pod of the workload by name (cut at 200), to choose from. */
  all?: string[]
  /** The pods that ended and the server looks for again (a crash loop, a container that starts late), by name. */
  looking?: string[] | null
}

export function parsePods(data: string): PodNames | null {
  try {
    const v = JSON.parse(data) as PodNames
    return Array.isArray(v.pods) && typeof v.total === 'number' ? v : null
  } catch {
    return null
  }
}

export interface PodEnd {
  i: number
  /** `retry`: still followed, its log cannot be opened for now; `open`: it opened again. */
  state: 'ended' | 'failed' | 'limit' | 'retry' | 'open'
  reason: string
}

export function parsePodEnd(data: string): PodEnd | null {
  try {
    const v = JSON.parse(data) as PodEnd
    return typeof v.i === 'number' && typeof v.state === 'string' ? v : null
  } catch {
    return null
  }
}

export interface Refusal {
  status: number
  reason: string
  code?: string
  cluster?: string
}

export function parseRefusal(data: string): Refusal | null {
  try {
    const v = JSON.parse(data) as Refusal
    return typeof v.status === 'number' ? v : null
  } catch {
    return null
  }
}

/** The one the pod lists names for a pod's position, or the position itself where it is not named yet. */
export const podLabel = (names: string[], i: number): string => names[i] ?? `#${i}`
