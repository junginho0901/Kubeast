// Where a logs panel's line leads (LogsPanel): its trace (①) and its Pod's drawer (②), worked out from the line and the
// cluster's links alone, with nothing read. The trace view and the Pod's drawer read the cluster selected in the
// console, so a panel of another cluster gets the trace's address outside Kubeast (when there is one) and no drawer.

import { lineTraceId, lineTraceUrl, type LineLinks } from '@/utils/signalLinks'
import type { LogSearchLine } from '@/services/api/types'
import { withTrace } from '../traces/traceParam'

const NAMESPACE = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/
const POD = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/

export interface LineLinkTargets {
  // search: the current address's query with ?trace=<id> (Kubeast's trace view); href: the trace's address outside
  trace?: { id: string; search?: string; href?: string }
  pod?: { namespace: string; pod: string }
}

export function lineLinkTargets(line: LogSearchLine, links: LineLinks, where: { cluster: string; currentCluster: string; search: string }): LineLinkTargets {
  const out: LineLinkTargets = {}
  if (links.mode === 'off') return out
  const sameCluster = !!where.cluster && where.cluster === where.currentCluster
  const id = lineTraceId(line, links.logToTrace)
  if (id) {
    if (links.logToTrace?.view && sameCluster) out.trace = { id, search: withTrace(where.search, id) }
    else {
      const href = lineTraceUrl(links.logToTrace, id)
      if (href) out.trace = { id, href }
    }
  }
  // a line read without its labels has none: the test of a missing value would read the word "undefined"
  const namespace = typeof line.namespace === 'string' ? line.namespace : ''
  const pod = typeof line.pod === 'string' ? line.pod : ''
  if (links.logToPod?.on && sameCluster && NAMESPACE.test(namespace) && namespace.length <= 63 && POD.test(pod) && pod.length <= 253) {
    out.pod = { namespace, pod }
  }
  return out
}
