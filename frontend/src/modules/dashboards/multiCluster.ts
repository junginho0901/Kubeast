// A `*` dashboard whose cluster variable holds several clusters: each Prometheus query is asked once a cluster through
// the panels' own read path (the same access checks); clusterMerge.ts puts the answers together. Nothing is imported
// here: the variables' and the requests' modules read it.

/** The most clusters one panel asks, where the server says none (chart multicluster.maxClustersPerPanel). */
export const MAX_CLUSTERS_PER_PANEL = 10

/** The most series a panel over several clusters draws; the rest are counted. */
export const MULTI_SERIES_MAX = 200

/** A cluster a panel is asked of, with the namespaces its reads are held to there. */
export interface PanelCluster {
  id: string
  name: string
  namespaces?: string[]
}

/**
 * The clusters a cluster variable's saved default names, read as dashboards-service reads them (reach.go clusterRefs):
 * none where the variable's choices come from a data source or a query (an import's), else current.value, one or a list.
 */
export function savedClusters(v: { current?: unknown; ext?: unknown }): string[] {
  const ext = (v.ext ?? {}) as Record<string, unknown>
  if (typeof ext['datasource.query'] === 'string' || typeof ext.clusterQuery === 'string') return []
  const current = v.current
  if (!current || typeof current !== 'object' || Array.isArray(current)) return []
  const value = (current as { value?: unknown }).value
  const out = new Set<string>()
  for (const x of Array.isArray(value) ? value : [value]) {
    if (x === undefined || x === null) continue
    const id = typeof x === 'string' ? x : JSON.stringify(x)
    if (id !== '' && id !== '$__all') out.add(id)
  }
  return [...out]
}

/** The reads a minute a person is taken to have where the cluster's features did not say (the query pool's default). */
export const DEFAULT_READS_PER_MINUTE = 240
/** The shortest refresh of a dashboard reading several clusters. */
export const SEVERAL_MIN_REFRESH_SECONDS = 30

/**
 * The shortest refresh of a dashboard that reads several clusters: its reads stay within 3/4 of a person's reads a
 * minute, and it is never under SEVERAL_MIN_REFRESH_SECONDS — also with the limit unknown (the features not read, the
 * query pool off), where nothing else would hold the reads back.
 */
export function refreshFloorSeconds(reads: number, perMinute: number | undefined): number {
  return Math.max(SEVERAL_MIN_REFRESH_SECONDS, Math.ceil((reads * 60) / ((perMinute || DEFAULT_READS_PER_MINUTE) * 0.75)))
}
