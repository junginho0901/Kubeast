import { useMemo } from 'react'
import { useObsSources } from '@/hooks/useObsSources'
import type { LogNames } from '@/utils/logNames'

/**
 * The log and trace stores a data condition does not read yet: those the cluster has none of, and those it has not said it
 * has (the features not in, or not readable), so no probe goes to a store before the cluster says it is there. The rule
 * stays unknown, which shows the panel, until the answer is in.
 * With it, the label names a log query of this cluster is written with: the same read of the features says both.
 */
export function useProbeStoresOff(cluster: string): { logs: boolean; traces: boolean; loki: boolean; logNames: LogNames } {
  const sources = useObsSources(cluster, { metrics: false })
  const logs = sources.logs.state !== 'on'
  const traces = sources.traces.state !== 'on'
  const loki = !logs && sources.logs.stores?.includes('loki') === true
  const { namespace, pod, container, podMetadata } = sources.logs.names
  return useMemo(() => ({ logs, traces, loki, logNames: { namespace, pod, container, ...(podMetadata ? { podMetadata } : {}) } }), [logs, traces, loki, namespace, pod, container, podMetadata])
}
