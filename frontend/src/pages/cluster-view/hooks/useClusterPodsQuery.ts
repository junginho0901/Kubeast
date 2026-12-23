import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/services/api'
import type { PodNodeSummary } from '@/services/api'
import { keepSameRead } from '@/utils/keepSameRead'
import { LIST_GATHER_MS, useKubeWatchList } from '@/services/useKubeWatchList'
import { unlessRefused } from '@/services/queryDefaults'
import type { RefreshFailed } from '@/hooks/useRefresh'
import { useHeldRead } from '@/hooks/useHeldRead'

// The namespaces, the nodes and the node map: how many pods each node has and their colours, counted by k8s-service
// (pods_nodes.go) so the page never holds every pod of a large cluster. Each node box fetches and watches its own
// pods when it comes on screen (PodNodeGrid). The map asks again every 2 s with the revision it has; while nothing a
// row shows changed the server answers "unchanged". The node list (control planes first, the NotReady and cordoned
// marks, the floating chat's node counts) follows the cluster through the Nodes page's own watch of /api/v1/nodes,
// shared on the tab with that page and a Node drawer: no poll, one watch per tab, its frames the node list's rows.

interface Params {
  selectedNamespace: string
  search: string
}

// the Nodes page's key, so both read and follow one list
export const NODE_LIST_KEY = ['cluster', 'nodes']

export type ClusterViewNode = { name: string; roles: string[]; status: string }

// What Cluster View reads of a node. A watch frame that changes nothing of it (a status report, an image or a label)
// keeps the same array — TanStack shares a select's result as it shares data — so the map, the boxes and the layers
// are not drawn again.
export function slimNodes(rows: unknown): ClusterViewNode[] {
  if (!Array.isArray(rows)) return []
  return rows.map((n: any) => ({ name: String(n?.name ?? ''), roles: Array.isArray(n?.roles) ? n.roles.map(String) : [], status: String(n?.status ?? '') }))
}

export function useClusterPodsQuery({ selectedNamespace, search }: Params) {
  const queryClient = useQueryClient()
  const { data: namespaces } = useQuery({
    queryKey: ['namespaces'],
    queryFn: () => api.getNamespaces(),
  })

  const params = { namespace: selectedNamespace === 'all' ? undefined : selectedNamespace, q: search || undefined }
  const key = ['cluster-view', 'nodes', params]
  const summaryQuery = useQuery({
    queryKey: key,
    queryFn: async () => {
      const prev = queryClient.getQueryData<PodNodeSummary>(key)
      const next = await api.getPodNodeSummary({ ...params, revision: prev?.revision || undefined })
      return next.unchanged && prev ? prev : next
    },
    // another namespace's map waits for its own answer; a search keeps the boxes (and their watches) while it is counted
    placeholderData: keepSameRead(key, ['q']),
    // listed counts (no revision) cost the cluster a list: ask less often
    refetchInterval: (query) => {
      const d = query.state.data
      if (!d) return false
      return unlessRefused(query.state.error, d.revision ? 2000 : 30000)
    },
  })

  const nodesQuery = useQuery({
    queryKey: NODE_LIST_KEY,
    queryFn: () => api.getNodes(false),
    select: slimNodes,
  })
  // after an answer was held, a refusal takes it down and says refused; another failure keeps it with a failure line that keeps its first time (heldRead)
  const summaryRead = useHeldRead(summaryQuery, key)
  const nodesRead = useHeldRead(nodesQuery, NODE_LIST_KEY)
  const summary = summaryRead.data
  const nodes = nodesRead.data
  const { isLoading, isError: summaryFailed, error: summaryError, refetch: refetchSummary } = summaryQuery
  const { isError: nodesFailed, error: nodesError, refetch: refetchNodes } = nodesQuery
  // only once the list was read: a grant the cluster refuses nodes is not asked again by a watch
  useKubeWatchList({
    enabled: Array.isArray(nodes),
    queryKey: NODE_LIST_KEY,
    path: '/api/v1/nodes',
    query: 'watch=1',
    gatherEveryMs: LIST_GATHER_MS,
  })

  // the map's read failed and none is held: the page says so, never "No pods found"
  // a first read that failed is not read again by itself: the page offers one (retry); a read again that fails while the last answer is held keeps the boxes and the page says so
  const retry = () => { void refetchSummary(); if (!nodes) void refetchNodes() }
  const readAgainFailed: RefreshFailed | null = summaryRead.failure ?? nodesRead.failure
  return { namespaces, summary, nodes, isLoading, summaryReadError: summaryFailed && !summary ? summaryError : null, nodesReadError: nodesFailed && !nodes ? nodesError : null, retry, readAgainFailed }
}
