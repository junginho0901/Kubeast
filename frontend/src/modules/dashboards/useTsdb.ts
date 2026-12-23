import { useQuery } from '@tanstack/react-query'

import { client } from '@/services/api/client'
import type { TsdbAnswer } from './Cardinality'
import { rememberSeriesCounts } from './seriesCounts'

/** The store's heaviest names: one read per cluster in five minutes (the server keeps it so too), only once asked. */
export function useTsdb(cluster: string, enabled: boolean) {
  return useQuery({
    queryKey: ['dashboards', 'tsdb', cluster],
    queryFn: async ({ signal }) => {
      const { data } = await client.get<TsdbAnswer>('/cluster/prometheus/tsdb', { params: { cluster }, signal, listStatus: false })
      rememberSeriesCounts(cluster, data)
      return data
    },
    enabled,
    staleTime: 300_000,
    gcTime: 600_000,
    retry: false,
    refetchOnWindowFocus: false,
  })
}
