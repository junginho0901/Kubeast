import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { formatTime } from '@/utils/time'
import {
  Activity,
  Server,
  RefreshCw,
  Clock,
} from 'lucide-react'
import {
  api,
  isMetricsUnavailableError,
} from '@/services/api'
import { RefusedMetrics } from '@/components/RefusedMetrics'
import { useAIContext } from '@/hooks/useAIContext'
import { useCluster } from '@/contexts/ClusterContext'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { ListPager } from '@/components/ListPager'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { usePagedItems } from '@/hooks/usePagedItems'
import { MonitoringSearch } from './MonitoringFilters'
import { MetricsRefreshFailed } from './MetricsRefreshFailed'
import { metricsReadPace, metricsRefreshFailure, metricsRefusal, refreshFailureForChat } from './metricsRefresh'
import { metricsNotShownLayer, metricsTabView } from './metricsTabView'
import type { NodeMetric } from './types'
import { openOnPress } from '@/components/openOnPress'
import { SortButton } from '@/components/SortButton'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { cpuToMillis, memoryToBytes } from '@/utils/resourceQuantity'
import { nextSort, percentOf, sortForChat, sortRows, type NodeSortKey, type SortState } from './monitoringSort'

const COLUMNS = 5

// A node's share of its allocatable as kubectl top prints it, with a bar: the accent, yellow from 60 %, red from 80 %.
function UsageCell({ text, testId }: { text: string; testId: string }) {
  // a node without a sample ('-') draws an empty bar
  const percent = parseFloat(text) || 0
  const bar = percent >= 80 ? 'bg-red-500' : percent >= 60 ? 'bg-mark-warning' : 'bg-primary-bright'
  const tone = percent >= 80 ? 'text-red-400' : percent >= 60 ? 'text-yellow-400' : 'text-slate-200'
  return (
    <div className="flex items-center gap-3">
      <div className="flex-1 h-2.5 bg-slate-700 rounded-full overflow-hidden">
        <div className={`h-full transition-all motion-reduce:transition-none duration-500 ${bar}`} style={{ width: `${Math.min(percent, 100)}%` }} />
      </div>
      <span className={`w-12 text-right font-medium tabular-nums ${tone}`} data-testid={testId}>{text}</span>
    </div>
  )
}

interface MonitoringNodesProps {
  /** the page's notice "Metrics server not available for this cluster" is on screen */
  pageNotice: boolean
  /** whether the tab's last answer says the cluster serves no metrics.k8s.io (the page's notice) */
  onMetricsUnavailable: (unavailable: boolean) => void
}

const parsePercent = percentOf

// the numbers the cells are made from; a node with no sample shows "-" and is last whichever way a column is turned
const nodeSortValue = (n: NodeMetric, key: NodeSortKey) =>
  key === 'name' ? n.name : key === 'cpu' ? cpuToMillis(n.cpu) : key === 'cpuPct' ? parsePercent(n.cpu_percent) : key === 'memory' ? memoryToBytes(n.memory) : parsePercent(n.memory_percent)
const sortedNodes = (nodes: NodeMetric[], sort: SortState<NodeSortKey> | null) => sortRows(nodes, sort, nodeSortValue, (n) => n.name)

const getLatestMetricTimestamp = (
  items: Array<{ timestamp?: string }> | undefined | null,
): Date | null => {
  if (!items || !Array.isArray(items) || items.length === 0) return null
  let latest: Date | null = null
  for (const item of items) {
    const ts = item?.timestamp as string | undefined
    if (!ts) continue
    const d = new Date(ts)
    if (isNaN(d.getTime())) continue
    if (!latest || d > latest) {
      latest = d
    }
  }
  return latest
}

export default function MonitoringNodes({
  pageNotice,
  onMetricsUnavailable,
}: MonitoringNodesProps) {
  const { t } = useTranslation()
  const { currentCluster } = useCluster()
  const { open: openDetail } = useResourceDetail()
  const [search, setSearch] = useState('')
  // the order of the table, in the browser: kept through the 5 s refresh, back to the list as it came on the third press
  const [sort, setSort] = useState<SortState<NodeSortKey> | null>(null)
  const sortHead = sortHeaderProps<NodeSortKey>(sort?.key ?? null, sort?.dir ?? 'asc', (key) => setSort((prev) => nextSort(prev, key)))

  // The node count comes from the node list, not from the metrics samples:
  // without metrics-server the metrics list is empty while the nodes exist.
  const { data: nodeList } = useQuery<any[]>({
    queryKey: ['nodes', currentCluster],
    queryFn: () => api.getNodes(),
    staleTime: 30000,
  })

  const { data: nodeMetricsRead, isLoading, error, dataUpdatedAt } = useQuery<NodeMetric[], Error>({
    queryKey: ['node-metrics', currentCluster],
    queryFn: api.getNodeMetrics,
    // every 5 s, not again once the cluster refused it, once a minute while it serves no metrics.k8s.io (metricsReadPace)
    ...metricsReadPace(),
    placeholderData: (prev, prevQuery) =>
      prevQuery && prevQuery.queryKey[1] === currentCluster ? prev : undefined,
  })
  // a refusal shows in place of the numbers, those read before it too, and so does no metrics.k8s.io; the floating chat is told the same
  const refusal = useMemo(() => metricsRefusal(error), [error])
  const notServed = isMetricsUnavailableError(error)
  const nodeMetrics = refusal || notServed ? undefined : nodeMetricsRead

  // a tab that has not answered yet (the Pods tab before a namespace is chosen) leaves the page's notice as it is
  const answered = Boolean(error) || dataUpdatedAt > 0
  useEffect(() => {
    if (answered) onMetricsUnavailable(notServed)
  }, [answered, notServed, onMetricsUnavailable])

  const refreshFailure = useMemo(() => metricsRefreshFailure(error, nodeMetrics, dataUpdatedAt), [error, nodeMetrics, dataUpdatedAt])

  // kubectl top nodes lists every node, those the metrics-server has no sample for last with <unknown>: the cards are
  // the node list's nodes, one without a sample showing -, so the count, the cards and the pager agree
  const allNodes = useMemo(() => {
    const metrics = Array.isArray(nodeMetrics) ? nodeMetrics : []
    const seen = new Set(metrics.map((m) => m.name))
    const missing = (Array.isArray(nodeList) ? nodeList : [])
      .filter((n) => n?.name && !seen.has(n.name))
      .map((n): NodeMetric => ({ name: n.name, cpu: '-', cpu_percent: '-', memory: '-', memory_percent: '-' }))
    return [...metrics, ...missing]
  }, [nodeMetrics, nodeList])

  // what the tab draws in place of its rows, and the floating chat is told the same: no count of usage without rows
  const view = metricsTabView({ isLoading, rows: nodeMetrics, refused: Boolean(refusal), error })

  // 플로팅 AI 위젯용 스냅샷 — 노드 메트릭 요약
  const aiSnapshot = useMemo(() => {
    if (view === 'refused') return { source: 'base' as const, summary: 'Node monitoring — no permission to view metrics', data: { tab: 'nodes', metrics_refused: refusal } }
    if (view !== 'rows') return metricsNotShownLayer(t, 'nodes', view, { error, notice: pageNotice })
    // the rows in the order of the screen (the chosen sort, else as they came)
    const items = sortedNodes(allNodes, sort)
    const highCpu = items.filter((n) => (parsePercent(n.cpu_percent) ?? 0) > 85)
    const highMem = items.filter((n) => (parsePercent(n.memory_percent) ?? 0) > 85)
    const prefix = highCpu.length > 0 || highMem.length > 0 ? '⚠️ ' : ''
    const summary = `${prefix}Node monitoring — nodes: ${items.length} ${refreshFailure ? 'usage, old values after a failed refresh' : 'live usage'}`
    return {
      source: 'base' as const,
      summary,
      data: {
        tab: 'nodes',
        sort: sortForChat(sort),
        ...(refreshFailure ? { refresh_failed: refreshFailureForChat(refreshFailure) } : {}),
        ...summarizeList(items as unknown as Record<string, unknown>[], {
          topN: 10,
          pickFields: ['name', 'cpu', 'cpu_percent', 'memory', 'memory_percent'],
          filterProblematic: (n) => {
            const cpu = parsePercent((n as unknown as NodeMetric).cpu_percent)
            const mem = parsePercent((n as unknown as NodeMetric).memory_percent)
            return (cpu !== null && cpu > 85) || (mem !== null && mem > 85)
          },
          interpret: () => {
            const out: string[] = []
            if (highCpu.length > 0) {
              out.push(
                `⚠️ CPU 85%+: ${highCpu.length} nodes: ${highCpu
                  .slice(0, 5)
                  .map((n) => n.name)
                  .join(', ')}`,
              )
            }
            if (highMem.length > 0) {
              out.push(
                `⚠️ memory 85%+: ${highMem.length} nodes: ${highMem
                  .slice(0, 5)
                  .map((n) => n.name)
                  .join(', ')}`,
              )
            }
            return out
          },
          linkBuilder: (n) => {
            const node = n as unknown as NodeMetric
            return buildResourceLink('Node', undefined, node.name)
          },
        }),
      },
    }
  }, [view, t, error, pageNotice, allNodes, refreshFailure, refusal, sort])

  useAIContext(aiSnapshot, [aiSnapshot])

  const latestNodeMetricTime = getLatestMetricTimestamp(nodeMetrics)

  const filteredNodes = useMemo(() => {
    const q = search.trim().toLowerCase()
    // sorted before the search and the page cut, so a 5 s refresh keeps the chosen order
    const ordered = sortedNodes(allNodes, sort)
    return q ? ordered.filter((n) => n.name.toLowerCase().includes(q)) : ordered
  }, [allNodes, search, sort])
  // a page at a time in a box sized to the screen, as the list pages; a new search or cluster starts at the first page
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ recalculationKey: filteredNodes.length })
  const { items: pagedNodes, page, totalPages, total, setPage } = usePagedItems(filteredNodes, rowsPerPage, `${search}|${currentCluster}`)
  const openNode = (name: string) => openDetail({ kind: 'Node', name })

  return (
    <div className="card flex-1 min-h-0 flex flex-col">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-6 shrink-0">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-slate-700/60">
            <Server className="w-6 h-6 text-slate-300" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-ink">{t('monitoring.nodes.title')}</h2>
          </div>
        </div>
        <div className="flex flex-col items-end gap-1 text-right">
          {latestNodeMetricTime && (
            <div className="flex items-center gap-2 text-sm text-slate-400">
              <div className={`w-2 h-2 rounded-full ${refreshFailure ? 'bg-mark-warning' : 'bg-mark-healthy'}`}></div>
              <span className="text-slate-400">{t('monitoring.autoRefresh')}</span>
            </div>
          )}
          {latestNodeMetricTime && (
            <p className="text-xs text-slate-400 flex items-center gap-2">
              <Clock className="w-4 h-4" />
              <span>
                {t('monitoring.metricTimestamp', { time: formatTime(latestNodeMetricTime) })}
              </span>
            </p>
          )}
          <p className="text-xs text-slate-500">{t('monitoring.fetchNote')}</p>
          {(nodeList || nodeMetrics) && (
            <p className="text-xs text-slate-400">
              {t('monitoring.nodes.total', { count: allNodes.length })}
            </p>
          )}
        </div>
      </div>

      {view === 'loading' ? (
        <div className="flex flex-col items-center justify-center py-12">
          <RefreshCw className="w-8 h-8 text-primary-400 animate-spin mb-4" />
          <p className="text-slate-400">{t('monitoring.loading')}</p>
        </div>
      ) : view === 'rows' ? (
        <div className="flex-1 min-h-0 flex flex-col">
        {refreshFailure && <MetricsRefreshFailed failure={refreshFailure} testId="node-metrics-refresh-failed" />}
        <MonitoringSearch value={search} onChange={setSearch} placeholder={t('monitoring.nodes.searchPlaceholder', 'Search nodes by name...')} testId="monitoring-node-search" />
        {/* one row a node, the columns kubectl top nodes prints */}
        <div ref={containerRef} className="flex-1 min-h-0 flex flex-col">
          <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
            <table className="w-full text-sm min-w-[760px] table-fixed">
              <thead ref={theadRef} className="text-slate-400">
                <tr>
                  <th className="text-left py-3 px-4 cursor-pointer" {...sortHead('name')}><SortButton>{t('monitoring.table.node', 'Node')}</SortButton></th>
                  <th className="text-left py-3 px-4 w-[130px] cursor-pointer" {...sortHead('cpu')}><SortButton>{t('monitoring.table.cpuUsage')}</SortButton></th>
                  <th className="text-left py-3 px-4 w-[240px] cursor-pointer" {...sortHead('cpuPct')}><SortButton>{t('monitoring.table.cpuPercent', 'CPU (% of allocatable)')}</SortButton></th>
                  <th className="text-left py-3 px-4 w-[150px] cursor-pointer" {...sortHead('memory')}><SortButton>{t('monitoring.table.memoryUsage')}</SortButton></th>
                  <th className="text-left py-3 px-4 w-[240px] cursor-pointer" {...sortHead('memoryPct')}><SortButton>{t('monitoring.table.memoryPercent', 'Memory (% of allocatable)')}</SortButton></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-700">
                {pagedNodes.map((node, idx) => (
                  <tr
                    key={node.name}
                    ref={idx === 0 ? firstRowRef : undefined}
                    // the row opens its Node from the keyboard too, as the card button it replaced did
                    {...openOnPress(() => openNode(node.name))}
                    data-testid="monitoring-node"
                    className="text-slate-200 hover:bg-slate-700/40 cursor-pointer"
                  >
                    <td className="py-3 px-4 font-medium text-ink">
                      <span className="flex items-center gap-2 min-w-0">
                        <Server className="w-4 h-4 text-slate-400 shrink-0" />
                        <span className="truncate" title={node.name}>{node.name}</span>
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-300">{node.cpu}</td>
                    <td className="py-3 px-4"><UsageCell text={node.cpu_percent} testId="monitoring-node-cpu-pct" /></td>
                    <td className="py-3 px-4 font-mono text-slate-300">{node.memory}</td>
                    <td className="py-3 px-4"><UsageCell text={node.memory_percent} testId="monitoring-node-memory-pct" /></td>
                  </tr>
                ))}
                {filteredNodes.length === 0 && (
                  <tr>
                    <td colSpan={COLUMNS} className="py-10 px-4 text-center text-slate-400" data-testid="monitoring-node-empty">{t('common.noSearchResults', 'No results found.')}</td>
                  </tr>
                )}
              </tbody>
              <AdaptiveTableFillerRows count={rowsPerPage - pagedNodes.length - (filteredNodes.length === 0 ? 1 : 0)} columnCount={COLUMNS} />
            </table>
          </div>
          <ListPager columnsId="monitoring/nodes" currentPage={page} totalPages={totalPages} total={total} rowsPerPage={rowsPerPage} onPageChange={setPage} testId="monitoring-node-pager" />
        </div>
        </div>
      ) : view === 'refused' && refusal ? (
        <RefusedMetrics path="/cluster/metrics/nodes" reason={refusal.reason} testId="node-metrics-forbidden" />
      ) : view === 'failed' && error ? (
        <div className="text-center py-12">
          <div className="flex flex-col items-center gap-4">
            <Activity className="w-12 h-12 text-red-400 animate-pulse motion-reduce:animate-none" />
            <div>
              <p className="text-red-400 font-medium" data-testid="node-metrics-error">{t('monitoring.nodes.errorTitle')}</p>
              {(error as any).response?.data?.detail && <p className="text-sm text-slate-400 mt-2">{(error as any).response.data.detail}</p>}
              <p className="text-sm text-slate-500 mt-2">{t('monitoring.pods.retrying')}</p>
            </div>
          </div>
        </div>
      ) : (
        <div className="text-center py-12">
          <p className="text-slate-400" data-testid="node-metrics-not-available">{t('monitoring.nodes.unavailable')}</p>
          <p className="text-sm text-slate-500 mt-2">{t('monitoring.metricsServerHint')}</p>
        </div>
      )}
    </div>
  )
}
