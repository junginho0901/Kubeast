import { useQuery } from '@tanstack/react-query'

import { customResourcesApi } from '@/services/api/custom_resources'
import { ruleCrdState, type CrdState } from './ruleDraft'

/** The read the key names: the list of the cluster the key holds, not the one selected at the time. */
export const readRuleCrds = (cluster: string) => customResourcesApi.getCRDs(false, cluster)

/**
 * Whether the cluster has the Prometheus Operator's rule kind. The list of the cluster's CRDs is read once, and only when
 * `wanted` is true (the screen has a draft it could offer: a PromQL panel, a service of the trace explorer), then held for
 * ten minutes. While it is unread or could not be read the state is unknown and the button is not drawn.
 */
export function useRuleCrd(cluster: string, wanted: boolean): CrdState {
  const q = useQuery({
    queryKey: ['dashboards', 'ruleCrd', cluster],
    queryFn: () => readRuleCrds(cluster),
    enabled: wanted && cluster !== '',
    staleTime: 10 * 60_000,
    retry: false,
  })
  return ruleCrdState(q.data, q.isError)
}
