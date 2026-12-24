import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { formatTime } from '@/utils/time'
import {
  Activity,
  Server,
  Clock,
} from '@/components/ui/icons'
import {
  api,
  isMetricsUnavailableError,
} from '@/services/api'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { RefusedMetrics } from '@/components/RefusedMetrics'
import { useAIContext } from '@/hooks/useAIContext'
import { useCluster } from '@/contexts/ClusterContext'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { ListPager } from '@/components/ui/TablePagination'
import { Card } from '@/components/ui/Card'
import { ResultSection } from '@/components/ui/ResultSection'
import { Table, TableBody, TableFillerRows, TableHead, Th, TableSkeletonRows } from '@/components/ui/Table'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { usePagedItems } from '@/hooks/usePagedItems'
import { MonitoringSearch } from './MonitoringFilters'
import { MetricsRefreshFailed } from './MetricsRefreshFailed'
import { metricsReadPace, metricsRefreshFailure, metricsRefusal, refreshFailureForChat } from './metricsRefresh'
import { metricsNotShownLayer, metricsTabView } from './metricsTabView'
import type { NodeMetric } from './types'
import { openOnPress } from '@/components/openOnPress'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { cpuToMillis, memoryToBytes } from '@/utils/resourceQuantity'
import { nextSort, percentOf, sortForChat, sortRows, type NodeSortKey, type SortState } from './monitoringSort'

const COLUMNS = 5

// A node's share of its allocatable as kubectl top prints it, with a bar: the accent, yellow from 60 %, red from 80 %.
function UsageCell({ text, testId, label }: { text: string; testId: string; label: string }) {
  // a node without a sample ('-') draws an empty bar
  const percent = parseFloat(text) || 0
  const tone = percent >= 80 ? 'text-fg-critical' : percent >= 60 ? 'text-fg-warning' : 'text-fg-neutral'
  return (
    <div className="flex items-center gap-3">
      <ProgressBar aria-label={label} value={percent} tone={percent >= 80 ? 'critical' : percent >= 60 ? 'warning' : 'brand'} className="h-2.5 flex-1" />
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
    <Card fill>
      <div className="flex flex-wrap items-start justify-between gap-3 mb-6 shrink-0">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-bg-neutral-weak/60">
            <Server className="w-6 h-6 text-fg-neutral-muted" />
          </div>
          <div>
            <h2 className="text-section-title text-fg-neutral">{t('monitoring.nodes.title')}</h2>
          </div>
        </div>
        <div className="flex flex-col items-end gap-1 text-right">
          {latestNodeMetricTime && (
            <div className="flex items-center gap-2 text-sm text-fg-neutral-muted">
              <div className={`w-2 h-2 rounded-full ${refreshFailure ? 'bg-mark-warning' : 'bg-mark-healthy'}`}></div>
              <span className="text-fg-neutral-muted">{t('monitoring.autoRefresh')}</span>
            </div>
          )}
          {latestNodeMetricTime && (
            <p className="text-xs text-fg-neutral-muted flex items-center gap-2">
              <Clock className="w-4 h-4" />
              <span>
                {t('monitoring.metricTimestamp', { time: formatTime(latestNodeMetricTime) })}
              </span>
            </p>
          )}
          <p className="text-xs text-fg-neutral-subtle">{t('monitoring.fetchNote')}</p>
          {(nodeList || nodeMetrics) && (
            <p className="text-xs text-fg-neutral-muted">
              {t('monitoring.nodes.total', { count: allNodes.length })}
            </p>
          )}
        </div>
      </div>

      {view === 'loading' ? (
        <Card className="overflow-hidden"><Table><TableBody divided={false}><TableSkeletonRows columns={6} label={t('monitoring.loading')} /></TableBody></Table></Card>
      ) : view === 'rows' ? (
        <div className="flex-1 min-h-0 flex flex-col">
        {refreshFailure && <MetricsRefreshFailed failure={refreshFailure} testId="node-metrics-refresh-failed" />}
        <MonitoringSearch value={search} onChange={setSearch} placeholder={t('monitoring.nodes.searchPlaceholder', 'Search nodes by name…')} testId="monitoring-node-search" />
        {/* one row a node, the columns kubectl top nodes prints */}
        <div ref={containerRef} className="flex-1 min-h-0 flex flex-col">
          <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
            <Table minWidth={760} fixed>
              <TableHead ref={theadRef}>
                <tr>
                  <Th {...sortHead('name')} sort={sort?.key === 'name' && sort.dir}>{t('monitoring.table.node', 'Node')}</Th>
                  <Th width={130} {...sortHead('cpu')} sort={sort?.key === 'cpu' && sort.dir}>{t('monitoring.table.cpuUsage')}</Th>
                  <Th width={240} {...sortHead('cpuPct')} sort={sort?.key === 'cpuPct' && sort.dir}>{t('monitoring.table.cpuPercent', 'CPU (% of allocatable)')}</Th>
                  <Th width={150} {...sortHead('memory')} sort={sort?.key === 'memory' && sort.dir}>{t('monitoring.table.memoryUsage')}</Th>
                  <Th width={240} {...sortHead('memoryPct')} sort={sort?.key === 'memoryPct' && sort.dir}>{t('monitoring.table.memoryPercent', 'Memory (% of allocatable)')}</Th>
                </tr>
              </TableHead>
              <TableBody>
                {pagedNodes.map((node, idx) => (
                  <tr
                    key={node.name}
                    ref={idx === 0 ? firstRowRef : undefined}
                    // the row opens its Node from the keyboard too, as the card button it replaced did
                    {...openOnPress(() => openNode(node.name))}
                    data-testid="monitoring-node"
                    className="text-fg-neutral hover:bg-bg-neutral-weak/40 cursor-pointer"
                  >
                    <td className="py-3 px-4 font-medium text-fg-neutral">
                      <span className="flex items-center gap-2 min-w-0">
                        <Server className="w-4 h-4 text-fg-neutral-muted shrink-0" />
                        <span className="truncate" title={node.name}>{node.name}</span>
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono text-fg-neutral">{node.cpu}</td>
                    <td className="py-3 px-4"><UsageCell text={node.cpu_percent} testId="monitoring-node-cpu-pct" label={`${node.name} ${t('monitoring.table.cpuPercent', 'CPU (% of allocatable)')}`} /></td>
                    <td className="py-3 px-4 font-mono text-fg-neutral">{node.memory}</td>
                    <td className="py-3 px-4"><UsageCell text={node.memory_percent} testId="monitoring-node-memory-pct" label={`${node.name} ${t('monitoring.table.memoryPercent', 'Memory (% of allocatable)')}`} /></td>
                  </tr>
                ))}
                {filteredNodes.length === 0 && (
                  <tr>
                    <td colSpan={COLUMNS} className="py-10 px-4 text-center text-fg-neutral-muted" data-testid="monitoring-node-empty">{t('common.noSearchResults', 'No results found.')}</td>
                  </tr>
                )}
              </TableBody>
              <TableFillerRows count={rowsPerPage - pagedNodes.length - (filteredNodes.length === 0 ? 1 : 0)} columnCount={COLUMNS} />
            </Table>
          </div>
          <ListPager columnsId="monitoring/nodes" currentPage={page} totalPages={totalPages} total={total} rowsPerPage={rowsPerPage} onPageChange={setPage} testId="monitoring-node-pager" />
        </div>
        </div>
      ) : view === 'refused' && refusal ? (
        <RefusedMetrics path="/cluster/metrics/nodes" reason={refusal.reason} testId="node-metrics-forbidden" />
      ) : view === 'failed' && error ? (
        <ResultSection size="small"
          className="py-12"
          icon={<Activity />}
          title={<span className="text-fg-critical" data-testid="node-metrics-error">{t('monitoring.nodes.errorTitle')}</span>}
          description={
            <>
              {(error as any).response?.data?.detail && <p>{(error as any).response.data.detail}</p>}
              <p>{t('monitoring.pods.retrying')}</p>
            </>
          }
        />
      ) : (
        <ResultSection size="small"
          className="py-12"
          title={<span data-testid="node-metrics-not-available">{t('monitoring.nodes.unavailable')}</span>}
          description={t('monitoring.metricsServerHint')}
        />
      )}
    </Card>
  )
}
