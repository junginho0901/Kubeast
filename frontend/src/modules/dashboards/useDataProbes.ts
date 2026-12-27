import { useQueries } from '@tanstack/react-query'

import { extendProbes, hasData, restOf, type ProbePlan } from './dataProbe'
import { runRequest, type RequestResult } from './queries'

function useReads(requests: ProbePlan['requests'], enabled: boolean): Record<string, boolean | undefined> {
  const entries = [...requests.entries()]
  const reads = useQueries({
    queries: entries.map(([, r]) => ({
      queryKey: ['dashboards', 'probe', r.cluster, r.expr, r.end],
      queryFn: ({ signal }: { signal: AbortSignal }) => runRequest(r, signal),
      enabled,
      staleTime: Infinity,
      gcTime: 120_000,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    })),
  })
  const out: Record<string, boolean | undefined> = {}
  entries.forEach(([key], i) => {
    out[key] = hasData(reads[i].data as RequestResult | undefined)
  })
  return out
}

/**
 * The probe reads of a plan, through the query cache and the dashboard's six-at-once limit; nothing is asked while enabled
 * is off. A row or tab whose first panels hold no value asks its others, within the same limit of reads (extendProbes).
 */
export function useDataProbes(plan: ProbePlan, enabled: boolean): Record<string, boolean | undefined> {
  const first = useReads(plan.requests, enabled)
  const rest = useReads(restOf(extendProbes(plan, first), plan).requests, enabled)
  return { ...first, ...rest }
}
