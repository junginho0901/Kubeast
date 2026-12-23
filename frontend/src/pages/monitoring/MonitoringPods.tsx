import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { formatTime } from '@/utils/time'
import {
  Box,
  RefreshCw,
  Activity,
  HardDrive,
  Cpu,
  Clock,
} from 'lucide-react'
import { ListPager } from '@/components/ListPager'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { RefusedMetrics } from '@/components/RefusedMetrics'
import { useAdaptiveTable } from '@/hooks/useAdaptiveTable'
import { usePagedItems } from '@/hooks/usePagedItems'
import { cpuToMillis, memoryToBytes } from '@/utils/resourceQuantity'
import { usageTone } from './podUsage'
import { SortButton } from '@/components/SortButton'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { nextSort, sortForChat, sortRows, type PodSortKey, type SortState } from './monitoringSort'
import {
  api,
  isMetricsUnavailableError,
} from '@/services/api'
import { useAIContext } from '@/hooks/useAIContext'
import { usePermission } from '@/hooks/usePermission'
import { useCluster } from '@/contexts/ClusterContext'
import { summarizeList } from '@/utils/aiContext/summarizeList'
import { buildResourceLink } from '@/utils/resourceLink'
import { MonitoringSearch, NamespaceFilter } from './MonitoringFilters'
import { MetricsRefreshFailed } from './MetricsRefreshFailed'
import { metricsReadPace, metricsRefreshFailure, metricsRefusal, refreshFailureForChat } from './metricsRefresh'
import { metricsNotShownLayer, metricsTabView } from './metricsTabView'
import type { PodMetric } from './types'
import { openOnPress } from '@/components/openOnPress'

interface MonitoringPodsProps {
  /** the page's notice "Metrics server not available for this cluster" is on screen */
  pageNotice: boolean
  /** whether the tab's last answer says the cluster serves no metrics.k8s.io (the page's notice) */
  onMetricsUnavailable: (unavailable: boolean) => void
  namespaces: { name: string }[] | undefined
}

const MIB = 1024 ** 2
const COLUMNS = 6

// a pod's row with the numbers its cells are made from; the limit columns are sorted by the % of the limit they show
function podRowOf(m: PodMetric) {
  const cpu = cpuToMillis(m.cpu)
  const memory = memoryToBytes(m.memory)
  // the pod's limits as the kubelet sizes its cgroup, null when it sets none (k8s-service podLimits)
  const cpuLimit = m.cpu_limit_millicores ?? null
  const memoryLimit = m.memory_limit_bytes ?? null
  return {
    metric: m,
    cpu,
    memory,
    cpuLimit,
    memoryLimit,
    cpuPct: cpu !== null && cpuLimit ? (cpu / cpuLimit) * 100 : null,
    memoryPct: memory !== null && memoryLimit ? (memory / memoryLimit) * 100 : null,
  }
}
type PodRow = ReturnType<typeof podRowOf>

const podSortValue = (r: PodRow, key: PodSortKey) =>
  key === 'name' ? r.metric.name : key === 'namespace' ? r.metric.namespace : key === 'cpu' ? r.cpu : key === 'cpuLimit' ? r.cpuPct : key === 'memory' ? r.memory : r.memoryPct
const sortedPodRows = (metrics: PodMetric[], sort: SortState<PodSortKey> | null) => sortRows(metrics.map(podRowOf), sort, podSortValue, (r) => r.metric.name)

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

export default function MonitoringPods({
  pageNotice,
  onMetricsUnavailable,
  namespaces,
}: MonitoringPodsProps) {
  const { t } = useTranslation()
  const [selectedNamespace, setSelectedNamespace] = useState<string>('')
  const [search, setSearch] = useState('')
  // the order of the table, in the browser: kept through the 5 s refresh, back to the list as it came on the third press
  const [sort, setSort] = useState<SortState<PodSortKey> | null>(null)
  const sortHead = sortHeaderProps<PodSortKey>(sort?.key ?? null, sort?.dir ?? 'asc', (key) => setSort((prev) => nextSort(prev, key)))
  const { currentCluster } = useCluster()
  const { open: openDetail } = useResourceDetail()
  // a grant limited to namespaces: "All namespaces" reads only those (k8s-service narrows), so an empty answer is theirs
  const limitedTo = usePermission().clusterNamespaces

  // Pod 리소스 사용량 (네임스페이스 선택 시에만 활성화, 5초마다 자동 갱신)
  const { data: podMetricsRead, isLoading, error, dataUpdatedAt } = useQuery<PodMetric[], Error>({
    queryKey: ['pod-metrics', currentCluster, selectedNamespace],
    // with each pod's limits from k8s-service's pod rows, so the page takes no pod list
    queryFn: () => api.getPodMetrics(selectedNamespace === 'all' ? undefined : selectedNamespace, true),
    // every 5 s, not again once the cluster refused it, once a minute while it serves no metrics.k8s.io (metricsReadPace)
    ...metricsReadPace(),
    enabled: !!selectedNamespace,
  })
  // a refusal shows in place of the numbers, those read before it too, and so does no metrics.k8s.io; the floating chat is told the same
  const refusal = useMemo(() => metricsRefusal(error), [error])
  const notServed = isMetricsUnavailableError(error)
  const podMetrics = refusal || notServed ? undefined : podMetricsRead

  // a tab that has not answered yet (the Pods tab before a namespace is chosen) leaves the page's notice as it is
  const answered = Boolean(error) || dataUpdatedAt > 0
  useEffect(() => {
    if (answered) onMetricsUnavailable(notServed)
  }, [answered, notServed, onMetricsUnavailable])

  const refreshFailure = useMemo(() => metricsRefreshFailure(error, podMetrics, dataUpdatedAt), [error, podMetrics, dataUpdatedAt])

  // what the tab draws in place of its rows, and the floating chat is told the same: no count of usage without rows
  const view = metricsTabView({ namespace: selectedNamespace, limitedTo, isLoading, rows: podMetrics, refused: Boolean(refusal), error })

  // sorted once for the table and the floating chat, before the search and the page cut, so a 5 s refresh keeps the chosen order
  const ordered = useMemo(() => (Array.isArray(podMetrics) ? sortedPodRows(podMetrics, sort) : []), [podMetrics, sort])
  const rows = ordered

  // 플로팅 AI 위젯용 스냅샷 — Pod 메트릭 요약
  const aiSnapshot = useMemo(() => {
    if (view === 'refused') {
      return { source: 'base' as const, summary: `Pod monitoring — ${selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace}: no permission to view metrics`, data: { tab: 'pods', filters: { namespace: selectedNamespace }, metrics_refused: refusal } }
    }
    if (view !== 'rows' || !podMetrics) return metricsNotShownLayer(t, 'pods', view, { error, namespace: selectedNamespace, limitedTo, notice: pageNotice })
    // the rows in the order of the screen (the chosen sort, else as they came)
    const items = ordered.map((r) => r.metric)
    const nsLabel = selectedNamespace === 'all' ? 'all namespaces' : selectedNamespace
    return {
      source: 'base' as const,
      summary: `Pod monitoring — ${nsLabel} Pod: ${items.length} ${refreshFailure ? 'usage, old values after a failed refresh' : 'live usage'}`,
      data: {
        tab: 'pods',
        ...(refreshFailure ? { refresh_failed: refreshFailureForChat(refreshFailure) } : {}),
        filters: { namespace: selectedNamespace },
        sort: sortForChat(sort),
        ...summarizeList(items as unknown as Record<string, unknown>[], {
          topN: 15,
          pickFields: ['name', 'namespace', 'cpu', 'memory'],
          linkBuilder: (p) => {
            const pod = p as unknown as PodMetric
            return buildResourceLink('Pod', pod.namespace, pod.name)
          },
        }),
      },
    }
  }, [view, t, error, pageNotice, podMetrics, ordered, selectedNamespace, limitedTo, refreshFailure, refusal, sort])

  useAIContext(aiSnapshot, [aiSnapshot])


  const podStats = podMetrics
    ? {
        totalPods: podMetrics.length,
        totalCpu: rows.reduce((acc, r) => acc + (r.cpu ?? 0), 0),
        totalMemory: Math.round(rows.reduce((acc, r) => acc + (r.memory ?? 0), 0) / MIB),
      }
    : null

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return q ? rows.filter((r) => r.metric.name.toLowerCase().includes(q)) : rows
  }, [rows, search])
  // a page at a time in a box sized to the screen, as the list pages; a new search, namespace or cluster starts at the
  // first page
  const { containerRef, bodyRef, theadRef, firstRowRef, rowsPerPage } = useAdaptiveTable({ recalculationKey: filteredRows.length })
  const { items: pagedRows, page, totalPages, total, setPage } = usePagedItems(filteredRows, rowsPerPage, `${search}|${selectedNamespace}|${currentCluster}`)

  const latestPodMetricTime = getLatestMetricTimestamp(podMetrics)

  return (
    <div className="card overflow-visible flex-1 min-h-0 flex flex-col">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4 shrink-0">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-slate-700/60">
            <Box className="w-6 h-6 text-slate-300" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-ink">{t('monitoring.pods.title')}</h2>
            <p className="text-sm text-slate-400">{t('monitoring.pods.subtitle')}</p>
          </div>
        </div>
        {selectedNamespace && (
          <div className="flex flex-col items-end gap-1 text-right">
            {latestPodMetricTime && (
              <div className="flex items-center gap-2 text-sm text-slate-400">
                <div className={`w-2 h-2 rounded-full ${refreshFailure ? 'bg-mark-warning' : 'bg-mark-healthy'}`}></div>
                <span className="text-slate-400">{t('monitoring.autoRefresh')}</span>
              </div>
            )}
            {latestPodMetricTime && (
              <p className="text-xs text-slate-400 flex items-center gap-2">
                <Clock className="w-4 h-4" />
                <span>
                  {t('monitoring.metricTimestamp', { time: formatTime(latestPodMetricTime) })}
                </span>
              </p>
            )}
            <p className="text-xs text-slate-500">{t('monitoring.fetchNote')}</p>
          </div>
        )}
      </div>

      {/* one row of controls at one height: the picker first at a fixed width, so it never moves when the search comes */}
      <div className="flex flex-wrap items-center gap-3 mb-4 shrink-0">
        <NamespaceFilter
          namespaces={namespaces}
          value={selectedNamespace}
          onChange={setSelectedNamespace}
        />
        {selectedNamespace && podMetrics && podMetrics.length > 0 && (
          <MonitoringSearch className="flex-1 min-w-64" value={search} onChange={setSearch} placeholder={t('monitoring.pods.searchPlaceholder', 'Search pods by name...')} testId="monitoring-pod-search" />
        )}
      </div>

      {/* 네임스페이스 미선택 시 안내 메시지 */}
      {!selectedNamespace && (
        <div className="text-center py-8 border-t border-slate-700">
          <Box className="w-12 h-12 text-slate-500 mx-auto mb-4" />
          <p className="text-slate-400 text-lg font-medium">
            {t('monitoring.namespace.promptTitle')}
          </p>
          <p className="text-sm text-slate-500 mt-2">
            {t('monitoring.namespace.promptSubtitle')}
          </p>
        </div>
      )}

      {selectedNamespace && refreshFailure && <MetricsRefreshFailed failure={refreshFailure} testId="pod-metrics-refresh-failed" />}

      {/* The cards keep their place with "-" while a read is under way, so the table below does not jump; one line
          each (icon, label, number), so the table keeps more of the screen */}
      {(view === 'loading' || view === 'rows' || view === 'none_in_namespace' || view === 'none_in_grant') && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4 shrink-0">
          {([
            [Box, t('monitoring.pods.totalPods'), podStats ? String(podStats.totalPods) : '-'],
            [Cpu, t('monitoring.pods.totalCpu'), podStats ? `${podStats.totalCpu}m` : '-'],
            [HardDrive, t('monitoring.pods.totalMemory'), podStats ? `${podStats.totalMemory}Mi` : '-'],
          ] as const).map(([Icon, label, value]) => (
            <div key={label} className="px-4 py-2 border-l border-slate-700 flex items-center gap-3">
              <Icon className="w-5 h-5 text-slate-500 shrink-0" />
              <p className="flex-1 min-w-0 text-sm text-slate-400">{label}</p>
              <p className="text-2xl font-medium text-ink tabular-nums">{value}</p>
            </div>
          ))}
        </div>
      )}

      {view === 'loading' ? (
        <div className="flex flex-col items-center justify-center py-12">
          <RefreshCw className="w-8 h-8 text-primary-400 animate-spin mb-4" />
          <p className="text-slate-400">{t('monitoring.loading')}</p>
        </div>
      ) : view === 'rows' ? (
        <div ref={containerRef} className="flex-1 min-h-0 flex flex-col">
          <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
          <table className="w-full">
            <thead ref={theadRef}>
              <tr className="border-b border-slate-700">
                <th className="text-left py-3 px-4 text-slate-400 font-medium cursor-pointer" {...sortHead('name')}>
                  <SortButton>{t('monitoring.table.pod')}</SortButton>
                </th>
                <th className="text-left py-3 px-4 text-slate-400 font-medium cursor-pointer" {...sortHead('namespace')}>
                  <SortButton>{t('monitoring.table.namespace')}</SortButton>
                </th>
                <th className="text-left py-3 px-4 text-slate-400 font-medium cursor-pointer" {...sortHead('cpu')}>
                  <SortButton>
                    <Cpu className="w-4 h-4" />
                    {t('monitoring.table.cpuUsage')}
                  </SortButton>
                </th>
                <th className="text-left py-3 px-4 text-slate-400 font-medium cursor-pointer" title={t('monitoring.table.sortByLimitPct', 'Sorted by the % of the limit')} {...sortHead('cpuLimit')}>
                  <SortButton>
                    <Cpu className="w-4 h-4" />
                    {t('monitoring.table.cpuLimit')}
                  </SortButton>
                </th>
                <th className="text-left py-3 px-4 text-slate-400 font-medium cursor-pointer" {...sortHead('memory')}>
                  <SortButton>
                    <HardDrive className="w-4 h-4" />
                    {t('monitoring.table.memoryUsage')}
                  </SortButton>
                </th>
                <th className="text-left py-3 px-4 text-slate-400 font-medium cursor-pointer" title={t('monitoring.table.sortByLimitPct', 'Sorted by the % of the limit')} {...sortHead('memoryLimit')}>
                  <SortButton>
                    <HardDrive className="w-4 h-4" />
                    {t('monitoring.table.memoryLimit')}
                  </SortButton>
                </th>
              </tr>
            </thead>
            <tbody>
              {pagedRows.map(({ metric: podMetric, cpuLimit, memoryLimit, cpuPct, memoryPct }, idx) => (
                <tr
                  key={`${podMetric.namespace}-${podMetric.name}`}
                  ref={idx === 0 ? firstRowRef : undefined}
                  {...openOnPress(() => openDetail({ kind: 'Pod', name: podMetric.name, namespace: podMetric.namespace }))}
                  data-testid="monitoring-pod-row"
                  className="border-b border-slate-700/50 hover:bg-slate-700/30 cursor-pointer"
                >
                  <td className="py-3 px-4 text-ink font-mono text-sm">{podMetric.name}</td>
                  <td className="py-3 px-4 font-mono text-xs text-slate-300">{podMetric.namespace}</td>
                  <td className="py-3 px-4">
                    <span className={`font-mono ${usageTone(cpuPct)}`} data-testid="monitoring-pod-cpu">{podMetric.cpu}</span>
                  </td>
                  <td className="py-3 px-4 font-mono text-sm">
                    {cpuLimit === null ? (
                      <span className="text-slate-500">-</span>
                    ) : (
                      <span className="text-slate-300">
                        {cpuLimit}m <span className="text-slate-400" data-testid="monitoring-pod-cpu-pct">({Math.round(cpuPct ?? 0)}%)</span>
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4">
                    <span className={`font-mono ${usageTone(memoryPct)}`}>{podMetric.memory}</span>
                  </td>
                  <td className="py-3 px-4 font-mono text-sm">
                    {memoryLimit === null ? (
                      <span className="text-slate-500">-</span>
                    ) : (
                      <span className="text-slate-300">
                        {Math.round(memoryLimit / MIB)}Mi <span className="text-slate-400">({Math.round(memoryPct ?? 0)}%)</span>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
              {filteredRows.length === 0 && (
                <tr>
                  <td colSpan={COLUMNS} className="py-10 px-4 text-center text-slate-400" data-testid="monitoring-pod-empty">
                    {t('common.noSearchResults', 'No results found.')}
                  </td>
                </tr>
              )}
            </tbody>
            <AdaptiveTableFillerRows count={rowsPerPage - pagedRows.length - (filteredRows.length === 0 ? 1 : 0)} columnCount={COLUMNS} />
          </table>
          </div>
          <ListPager columnsId="monitoring/pods" currentPage={page} totalPages={totalPages} total={total} rowsPerPage={rowsPerPage} onPageChange={setPage} testId="monitoring-pod-pager" />
        </div>
      ) : view === 'refused' && refusal ? (
        <RefusedMetrics path="/cluster/metrics/pods" reason={refusal.reason} testId="pod-metrics-forbidden" />
      ) : view === 'failed' && error ? (
        <div className="text-center py-12">
          <div className="flex flex-col items-center gap-4">
            <Activity className="w-12 h-12 text-red-400 animate-pulse motion-reduce:animate-none" />
            <div>
              <p className="text-red-400 font-medium" data-testid="pod-metrics-error">{t('monitoring.pods.errorTitle')}</p>
              {(error as any).response?.data?.detail && <p className="text-sm text-slate-400 mt-2">{(error as any).response.data.detail}</p>}
              <p className="text-sm text-slate-500 mt-2">{t('monitoring.pods.retrying')}</p>
            </div>
          </div>
        </div>
      ) : view === 'none_in_namespace' ? (
        <div className="text-center py-12">
          <p className="text-slate-400" data-testid="pod-metrics-none-in-namespace">{t('monitoring.pods.noPodsInNamespace', { namespace: selectedNamespace })}</p>
        </div>
      ) : view === 'none_in_grant' ? (
        <div className="text-center py-12">
          <p className="text-notice-text-empty" data-testid="pod-metrics-none-in-grant">{t('monitoring.pods.noneInGrant')}</p>
          <p className="text-sm text-notice-text-muted mt-2">{t('monitoring.pods.noneInGrantHint', { namespaces: limitedTo?.join(', ') })}</p>
        </div>
      ) : view === 'unavailable' || view === 'no_samples' ? (
        <div className="text-center py-12">
          <p className="text-slate-400" data-testid="pod-metrics-not-available">{t('monitoring.pods.unavailableAll')}</p>
          <p className="text-sm text-slate-500 mt-2">{t('monitoring.metricsServerHint')}</p>
        </div>
      ) : null}
    </div>
  )
}
