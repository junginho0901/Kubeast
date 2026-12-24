import { useMemo } from 'react'
import { useObsSources } from '@/hooks/useObsSources'

/**
 * The log and trace stores a data condition does not read yet: those the cluster has none of, and those it has not said it
 * has (the features not in, or not readable), so no probe goes to a store before the cluster says it is there. The rule
 * stays unknown, which shows the panel, until the answer is in.
 */
export function useProbeStoresOff(cluster: string): { logs: boolean; traces: boolean } {
  const sources = useObsSources(cluster, { metrics: false })
  const logs = sources.logs.state !== 'on'
  const traces = sources.traces.state !== 'on'
  return useMemo(() => ({ logs, traces }), [logs, traces])
}
