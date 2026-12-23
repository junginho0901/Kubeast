import { useQueries } from '@tanstack/react-query'

import { hasData, type ProbePlan } from './dataProbe'
import { runRequest, type RequestResult } from './queries'

/** The probe reads of a plan, through the query cache and the dashboard's six-at-once limit; nothing is asked while enabled is off. */
export function useDataProbes(plan: ProbePlan, enabled: boolean): Record<string, boolean | undefined> {
  const entries = [...plan.requests.entries()]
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
