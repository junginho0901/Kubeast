// GPUPods 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/gpu/GPUPods.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + metrics 컬럼 + pagination footer) 추출. useAdaptiveTable
// 의 ref/rowsPerPage 는 부모에서 hook 호출 후 props 로 전달.
// 7 sortable 컬럼 (namespace + name + node + GPUs + vendor + status + age) +
// 2 optional 컬럼 (GPU Util + Mem Util, metricsAvailable 일 때만; Prometheus 가 설정됐는데 응답하지 않으면
// 그 두 칸의 머리글이 이유를 말한다 — metricsFailure).
// min-w-[1090px].

import type { Dispatch, RefObject, SetStateAction } from 'react'
import { ChevronDown, ChevronUp, Loader2 } from 'lucide-react'
import type { GPUPodInfo } from '@/services/api'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { failureText } from '@/utils/failureText'
import { useMetricsNotReadForChat } from '@/hooks/useMetricsNotRead'
import { prometheusNotRead } from '@/utils/aiContext/metricsNotRead'
import { formatAge, getStatusColor, type SortKey } from './gpuPodsHelpers'
import { vendorNames, type PodGpuUsage } from '../gpuNumbers'
import { Trans } from 'react-i18next'
import { openOnPress } from '@/components/openOnPress'
import { SortButton } from '@/components/SortButton'
import { sortHeaderProps } from '@/components/sortHeaderProps'

interface OpenDetailArgs {
  kind: string
  name: string
  namespace: string
}

interface Props {
  pagedPods: GPUPodInfo[]
  sortedPodsLength: number
  isLoading: boolean
  metricsAvailable: boolean
  // the metrics read's error when the cluster's Prometheus is set but did not answer
  metricsFailure?: unknown
  podMetricsMap: Map<string, PodGpuUsage>
  showCharts: boolean
  sortKey: SortKey
  setSortKey: Dispatch<SetStateAction<SortKey>>
  sortDir: 'asc' | 'desc'
  setSortDir: Dispatch<SetStateAction<'asc' | 'desc'>>
  currentPage: number
  setCurrentPage: Dispatch<SetStateAction<number>>
  searching?: boolean
  totalPages: number
  rowsPerPage: number
  tableContainerRef: RefObject<HTMLDivElement | null>
  tableBodyRef: RefObject<HTMLDivElement | null>
  theadRef: RefObject<HTMLTableSectionElement | null>
  firstRowRef: RefObject<HTMLTableRowElement | null>
  openDetail: (args: OpenDetailArgs) => void
  tr: (key: string, fallback: string, options?: Record<string, any>) => string
}

export function GPUPodsTable({
  pagedPods,
  sortedPodsLength,
  isLoading,
  metricsAvailable,
  metricsFailure = null,
  podMetricsMap,
  showCharts,
  sortKey,
  setSortKey,
  sortDir,
  setSortDir,
  currentPage,
  setCurrentPage,
  searching,
  totalPages,
  rowsPerPage,
  tableContainerRef,
  tableBodyRef,
  theadRef,
  firstRowRef,
  openDetail,
  tr,
}: Props) {
  const notAnswering = metricsFailure ? tr('gpuDashboardPage.realtime.notAnswering', 'Prometheus did not answer: {{reason}}', { reason: failureText(metricsFailure) }) : null
  useMetricsNotReadForChat(notAnswering ? prometheusNotRead(tr('gpuPods.table.gpuUtil', 'GPU util'), notAnswering, failureText(metricsFailure)) : null)
  const handleSort = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) {
      setSortKey(key)
      setSortDir('asc')
      return
    }
    if (sortDir === 'asc') {
      setSortDir('desc')
      return
    }
    setSortKey(null)
  }

  const sortHead = sortHeaderProps(sortKey, sortDir, handleSort)
  const renderSortIcon = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) return null
    return sortDir === 'asc' ? (
      <ChevronUp className="w-3.5 h-3.5 text-slate-300" />
    ) : (
      <ChevronDown className="w-3.5 h-3.5 text-slate-300" />
    )
  }

  // the two metric columns stay while Prometheus did not answer: their header says why they hold no number
  const columnCount = metricsAvailable || !!metricsFailure ? 9 : 7

  return (
    <div ref={tableContainerRef} className={`card flex flex-col ${showCharts ? 'min-h-[420px]' : 'flex-1 min-h-0'}`}>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <table className="w-full text-sm min-w-[1090px] table-fixed">
          <thead ref={theadRef} className="text-slate-400">
            <tr>
              <th className="col-low text-left py-3 px-4 w-[150px] cursor-pointer" {...sortHead('namespace')}>
                <SortButton>{tr('gpuPods.table.namespace', 'Namespace')}{renderSortIcon('namespace')}</SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[260px] cursor-pointer" {...sortHead('name')}>
                <SortButton>{tr('gpuPods.table.name', 'Name')}{renderSortIcon('name')}</SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[200px] cursor-pointer" {...sortHead('node_name')}>
                <SortButton>{tr('gpuPods.table.node', 'Node')}{renderSortIcon('node_name')}</SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[100px] cursor-pointer" {...sortHead('gpu_requested')}>
                <SortButton>{tr('gpuPods.table.gpus', 'GPUs')}{renderSortIcon('gpu_requested')}</SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[110px] cursor-pointer" {...sortHead('gpu_vendor')}>
                <SortButton>{tr('gpuPods.table.vendor', 'Vendor')}{renderSortIcon('gpu_vendor')}</SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[130px] cursor-pointer" {...sortHead('status')}>
                <SortButton>{tr('gpuPods.table.status', 'Status')}{renderSortIcon('status')}</SortButton>
              </th>
              <th className="col-low text-left py-3 px-4 w-[100px] cursor-pointer" {...sortHead('age')}>
                <SortButton>{tr('gpuPods.table.age', 'Age')}{renderSortIcon('age')}</SortButton>
              </th>
              {metricsAvailable && (
                <>
                  <th className="text-left py-3 px-4 w-[140px]">
                    {tr('gpuPods.table.gpuUtil', 'GPU util')}
                  </th>
                  <th className="text-left py-3 px-4 w-[140px]">
                    {tr('gpuPods.table.memUtil', 'Mem util')}
                  </th>
                </>
              )}
              {!!metricsFailure && (
                <th colSpan={2} className="text-left py-3 px-4 w-[280px] text-xs font-normal break-words" data-testid="gpu-pods-metrics-not-answering">
                  {notAnswering}
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700">
            {pagedPods.map((pod, idx) => {
              const podKey = `${pod.namespace}/${pod.name}`
              const podMetric = podMetricsMap.get(podKey)
              return (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={podKey}
                className="text-slate-200 hover:bg-slate-800/60 cursor-pointer"
                {...openOnPress(() => openDetail({ kind: 'Pod', name: pod.name, namespace: pod.namespace }))}
              >
                <td className="col-low py-3 px-4 text-xs font-mono" title={pod.namespace}><span className="block truncate">{pod.namespace}</span></td>
                <td className="py-3 px-4 font-medium text-ink"><span className="block truncate">{pod.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{pod.node_name || '-'}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{pod.gpu_requested}</td>
                <td className="py-3 px-4 text-xs"><span className="block truncate">{vendorNames(pod.gpu_vendors) || '-'}</span></td>
                <td className="py-3 px-4">
                  <span className={`badge ${getStatusColor(pod.status)}`}>{pod.status}</span>
                </td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(pod.created_at)}</td>
                {metricsAvailable && (
                  <>
                    <td className="py-3 px-4">
                      {podMetric && podMetric.gpu_util !== null ? (
                        <div className="flex items-center gap-2">
                          <div className="w-16 h-2 bg-slate-800 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full ${podMetric.gpu_util >= 80 ? 'bg-red-500' : podMetric.gpu_util >= 50 ? 'bg-mark-warning' : 'bg-primary-bright'}`}
                              style={{ width: `${Math.min(podMetric.gpu_util, 100)}%` }}
                            />
                          </div>
                          <span className="text-xs font-mono">{Math.round(podMetric.gpu_util)}%</span>
                        </div>
                      ) : (
                        <span className="text-xs text-slate-500">-</span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      {podMetric && podMetric.memory_util_percent !== null ? (
                        <div className="flex items-center gap-2">
                          <div className="w-16 h-2 bg-slate-800 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full ${podMetric.memory_util_percent >= 80 ? 'bg-red-500' : podMetric.memory_util_percent >= 50 ? 'bg-mark-warning' : 'bg-primary-bright'}`}
                              style={{ width: `${Math.min(podMetric.memory_util_percent, 100)}%` }}
                            />
                          </div>
                          <span className="text-xs font-mono">{Math.round(podMetric.memory_util_percent)}%</span>
                        </div>
                      ) : (
                        <span className="text-xs text-slate-500">-</span>
                      )}
                    </td>
                  </>
                )}
                {!!metricsFailure && (
                  <>
                    <td className="py-3 px-4"><span className="text-xs text-slate-500">-</span></td>
                    <td className="py-3 px-4"><span className="text-xs text-slate-500">-</span></td>
                  </>
                )}
              </tr>
              )
            })}
            {isLoading && (
              <tr>
                <td colSpan={columnCount} className="py-10 px-4 text-center text-slate-400">
                  <div className="inline-flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    
                    <Trans i18nKey="common.loading" />
                  </div>
                </td>
              </tr>
            )}
            {sortedPodsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={columnCount} resource="gpu" searching={searching} />
            )}
          </tbody>
            <AdaptiveTableFillerRows count={rowsPerPage - pagedPods.length} columnCount={columnCount} />
        </table>
      </div>
      <ListPager columnsId="gpu/pods" currentPage={currentPage} totalPages={totalPages} total={sortedPodsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </div>
  )
}
