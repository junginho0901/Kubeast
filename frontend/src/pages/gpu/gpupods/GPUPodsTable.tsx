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
import type { GPUPodInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import { failureText } from '@/utils/failureText'
import { useMetricsNotReadForChat } from '@/hooks/useMetricsNotRead'
import { prometheusNotRead } from '@/utils/aiContext/metricsNotRead'
import { formatAge, getStatusColor, type SortKey } from './gpuPodsHelpers'
import { vendorNames, type PodGpuUsage } from '../gpuNumbers'
import { openOnPress } from '@/components/openOnPress'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { Badge } from '@/components/ui/Badge'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { Card } from '@/components/ui/Card'
import { StoreWarnings } from '@/components/StoreWarnings'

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
  storeWarnings?: string[]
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
  storeWarnings,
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
  useMetricsNotReadForChat(notAnswering ? prometheusNotRead(tr('gpuPods.table.gpuUtil', 'GPU utilization'), notAnswering, failureText(metricsFailure)) : null)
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
  // the two metric columns stay while Prometheus did not answer: their header says why they hold no number
  const columnCount = metricsAvailable || !!metricsFailure ? 9 : 7

  return (
    <Card ref={tableContainerRef} fill={!showCharts} className={showCharts ? 'flex min-h-[420px] flex-col' : undefined}>
      <StoreWarnings warnings={storeWarnings} />
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table minWidth={1090} fixed>
          <TableHead ref={theadRef}>
            <tr>
              <Th low width={150} {...sortHead('namespace')} sort={sortKey === 'namespace' && sortDir}>{tr('gpuPods.table.namespace', 'Namespace')}</Th>
              <Th width={260} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('gpuPods.table.name', 'Name')}</Th>
              <Th width={200} {...sortHead('node_name')} sort={sortKey === 'node_name' && sortDir}>{tr('gpuPods.table.node', 'Node')}</Th>
              <Th width={100} {...sortHead('gpu_requested')} sort={sortKey === 'gpu_requested' && sortDir}>{tr('gpuPods.table.gpus', 'GPUs')}</Th>
              <Th width={110} {...sortHead('gpu_vendor')} sort={sortKey === 'gpu_vendor' && sortDir}>{tr('gpuPods.table.vendor', 'Vendor')}</Th>
              <Th width={130} {...sortHead('status')} sort={sortKey === 'status' && sortDir}>{tr('gpuPods.table.status', 'Status')}</Th>
              <Th low width={100} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('gpuPods.table.age', 'Age')}</Th>
              {metricsAvailable && (
                <>
                  <Th width={140}>
                    {tr('gpuPods.table.gpuUtil', 'GPU utilization')}
                  </Th>
                  <Th width={140}>
                    {tr('gpuPods.table.memUtil', 'Memory utilization')}
                  </Th>
                </>
              )}
              {!!metricsFailure && (
                <Th colSpan={2}  data-testid="gpu-pods-metrics-not-answering" width={280} className="text-xs font-normal break-words">
                  {notAnswering}
                </Th>
              )}
            </tr>
          </TableHead>
          <TableBody>
            {pagedPods.map((pod, idx) => {
              const podKey = `${pod.namespace}/${pod.name}`
              const podMetric = podMetricsMap.get(podKey)
              return (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={podKey}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({ kind: 'Pod', name: pod.name, namespace: pod.namespace }))}
              >
                <td className="col-low py-3 px-4 text-xs font-mono" title={pod.namespace}><span className="block truncate">{pod.namespace}</span></td>
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{pod.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{pod.node_name || '-'}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{pod.gpu_requested}</td>
                <td className="py-3 px-4 text-xs"><span className="block truncate">{vendorNames(pod.gpu_vendors) || '-'}</span></td>
                <td className="py-3 px-4">
                  <Badge tone={getStatusColor(pod.status)}>{pod.status}</Badge>
                </td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(pod.created_at)}</td>
                {metricsAvailable && (
                  <>
                    <td className="py-3 px-4">
                      {podMetric && podMetric.gpu_util !== null ? (
                        <div className="flex items-center gap-2">
                          <ProgressBar aria-label={`${pod.name} ${tr('gpuDashboardPage.realtime.core', 'Core')}`} className="w-16 h-2" value={podMetric.gpu_util} tone={podMetric.gpu_util >= 80 ? 'critical' : podMetric.gpu_util >= 50 ? 'warning' : 'brand'} />
                          <span className="text-xs font-mono">{Math.round(podMetric.gpu_util)}%</span>
                        </div>
                      ) : (
                        <span className="text-xs text-fg-neutral-subtle">-</span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      {podMetric && podMetric.memory_util_percent !== null ? (
                        <div className="flex items-center gap-2">
                          <ProgressBar aria-label={`${pod.name} ${tr('gpuDashboardPage.realtime.mem', 'Mem')}`} className="w-16 h-2" value={podMetric.memory_util_percent} tone={podMetric.memory_util_percent >= 80 ? 'critical' : podMetric.memory_util_percent >= 50 ? 'warning' : 'brand'} />
                          <span className="text-xs font-mono">{Math.round(podMetric.memory_util_percent)}%</span>
                        </div>
                      ) : (
                        <span className="text-xs text-fg-neutral-subtle">-</span>
                      )}
                    </td>
                  </>
                )}
                {!!metricsFailure && (
                  <>
                    <td className="py-3 px-4"><span className="text-xs text-fg-neutral-subtle">-</span></td>
                    <td className="py-3 px-4"><span className="text-xs text-fg-neutral-subtle">-</span></td>
                  </>
                )}
              </tr>
              )
            })}
            {isLoading && (
              <TableSkeletonRows columns={columnCount} label={tr('common.loading', 'Loading…')} />
            )}
            {sortedPodsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={columnCount} resource="gpu" searching={searching} />
            )}
          </TableBody>
            <TableFillerRows count={rowsPerPage - pagedPods.length} columnCount={columnCount} />
        </Table>
      </div>
      <ListPager columnsId="gpu/pods" currentPage={currentPage} totalPages={totalPages} total={sortedPodsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
