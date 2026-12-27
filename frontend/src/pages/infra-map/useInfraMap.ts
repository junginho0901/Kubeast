// The five reads of the map. Each is read on entry and on Refresh only: no interval, no focus or reconnect reread.
import { useQuery } from '@tanstack/react-query'
import { api, isForbiddenError } from '@/services/api'
import { useHeldRead } from '@/hooks/useHeldRead'
import { useRefresh, refreshAll } from '@/hooks/useRefresh'
import { isClusterGone } from '@/utils/clusterGone'
import { mapOverLimits, buildInfraMap, type InfraMapReads, type LayerRead } from './model'

const ONCE = {
  refetchOnMount: 'always',
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  refetchInterval: false,
  retry: false,
} as const

/** undefined while the first read is on its way. A read that failed after one that worked keeps its rows. */
export function layerRead<T>(q: { data?: T[]; error: unknown }): LayerRead<T> | undefined {
  if (isForbiddenError(q.error)) return { failed: 'forbidden' }
  if (q.data) return { items: q.data }
  return q.error ? { failed: 'error' } : undefined
}

// A 404 that is not of a gone cluster: there is no HTTPRoute to read, which is not a failure.
async function routesOrNone(read: () => ReturnType<typeof api.getAllHTTPRoutes>) {
  try {
    return await read()
  } catch (e) {
    if ((e as { response?: { status?: number } })?.response?.status === 404 && !isClusterGone(e)) return []
    throw e
  }
}

export function useInfraMap(namespace: string, clusterWide: boolean) {
  const key = namespace || '*'
  const pods = useQuery({ queryKey: ['infra-map', 'pods', key], queryFn: () => api.getPodMap(namespace ? { namespace } : {}), ...ONCE })
  // the other four are not read for a map that is not drawn
  const enabled = !!pods.data && !pods.data.over && !isForbiddenError(pods.error)
  const nodes = useQuery({ queryKey: ['infra-map', 'nodes'], queryFn: () => api.getNodes(), enabled, ...ONCE })
  const services = useQuery({ queryKey: ['infra-map', 'services', key], queryFn: () => (namespace ? api.getServices(namespace) : api.getAllServices()), enabled, ...ONCE })
  const ingresses = useQuery({ queryKey: ['infra-map', 'ingresses', key], queryFn: () => (namespace ? api.getIngresses(namespace) : api.getAllIngresses()), enabled, ...ONCE })
  const routes = useQuery({
    queryKey: ['infra-map', 'routes', key],
    queryFn: () => routesOrNone(() => (namespace ? api.getHTTPRoutes(namespace) : api.getAllHTTPRoutes())),
    enabled,
    ...ONCE,
  })

  const { refresh, refreshing, failure } = useRefresh(async () => {
    const fresh = await pods.refetch({ throwOnError: true })
    if (!fresh.data || fresh.data.over) return
    await refreshAll([nodes, services, ingresses, routes].map((q) => q.refetch({ throwOnError: true })))
    // selecting writes ?selected=, which reads nothing again: the failure and the time it was read at stay
  }, ['selected'])

  // a read again that failed while its rows are held (entering again, a namespace seen before) is said, not only a Refresh's
  const held = [
    { at: pods.dataUpdatedAt, failure: useHeldRead(pods, ['pods', key]).failure },
    { at: nodes.dataUpdatedAt, failure: useHeldRead(nodes, ['nodes']).failure },
    { at: services.dataUpdatedAt, failure: useHeldRead(services, ['services', key]).failure },
    { at: ingresses.dataUpdatedAt, failure: useHeldRead(ingresses, ['ingresses', key]).failure },
    { at: routes.dataUpdatedAt, failure: useHeldRead(routes, ['routes', key]).failure },
  ].filter((r) => r.failure)

  const layers = { nodes: layerRead(nodes), services: layerRead(services), ingresses: layerRead(ingresses), routes: layerRead(routes) }
  const off = { items: [] }
  const all = enabled
    ? layers.nodes && layers.services && layers.ingresses && layers.routes
      ? { nodes: layers.nodes, services: layers.services, ingresses: layers.ingresses, routes: layers.routes }
      : undefined
    : { nodes: off, services: off, ingresses: off, routes: off }
  const reads: InfraMapReads | undefined = pods.data && all && !isForbiddenError(pods.error) ? { pods: pods.data, ...all, namespace, clusterWide } : undefined

  return {
    reads,
    error: pods.data && !isForbiddenError(pods.error) ? null : pods.error,
    retry: () => void pods.refetch(),
    refresh,
    refreshing,
    failure: failure ?? held[0]?.failure ?? null,
    // the oldest rows shown among the reads that failed
    readAt: held.length ? Math.min(...held.map((r) => r.at)) : pods.dataUpdatedAt,
  }
}

export function buildMap(reads: InfraMapReads) {
  const model = buildInfraMap(reads)
  return { model, over: mapOverLimits(reads.pods, model) }
}
