import { skipToken, useQuery } from '@tanstack/react-query'

import type { QueryStore } from '../explore/completion'
import { storesOffered } from '../explore/explorePanel'
import { useObsSources } from '@/hooks/useObsSources'
import type { LogNames } from '@/utils/logNames'
import type { PrometheusStatus } from '@/services/api'

/**
 * The stores of the console's cluster the person may read and whether its Metrics screen is on, for the entries of a value's
 * menu that lead there. A dashboard that is only looked at reads none of it: the cluster's features are what the console
 * already holds (never asked for here, and for a panel of another cluster not at all), and the Prometheus status is what
 * the console's own reader (the layout's, under the same key) puts in the cache. This one only follows that key: it has no
 * read to run, so it can start none, and a status that lands after the page was drawn, or a later read that failed, is
 * what the entries then follow. With no status held there is no entry that needs Prometheus.
 */
export function useNavSources(sameCluster: boolean, cluster: string): { offered: QueryStore[]; metrics: boolean; logNames?: LogNames; traceNamespace?: string; traceJaeger?: boolean } {
  const obs = useObsSources(sameCluster ? cluster : undefined, { metrics: false, enabled: sameCluster })
  const status = useQuery<PrometheusStatus>({ queryKey: ['obs-prometheus-status', cluster], queryFn: skipToken, enabled: false })
  if (!sameCluster) return { offered: [], metrics: false }
  const metrics = obs.metrics.state !== 'off' && !status.isError && status.data?.available === true
  return { offered: [...(metrics ? (['prometheus'] as const) : []), ...storesOffered(obs).filter((s) => s !== 'prometheus')], metrics, logNames: obs.logs.names, traceNamespace: obs.traces.namespaceAttribute, traceJaeger: obs.traces.stores.includes('jaeger') }
}
