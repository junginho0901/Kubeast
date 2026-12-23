// Pod 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/workloads/Pods.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import { ChevronDown, ChevronUp, Loader2 } from 'lucide-react'
import type { PodListRow } from '@/services/api'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { formatAge, getStatusColor, runningNotReady, type SortKey } from './podHelpers'
import { Trans } from 'react-i18next'
import { openOnPress } from '@/components/openOnPress'
import { BulkCell, BulkHeadCell, type BulkColumn } from '@/components/bulk/BulkCheck'
import { SortButton } from '@/components/SortButton'
import { sortHeaderProps } from '@/components/sortHeaderProps'

interface OpenDetailArgs {
  kind: string
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
}

interface Props {
  pagedPods: PodListRow[]
  sortedPodsLength: number
  isLoadingPods: boolean
  showNamespaceColumn: boolean
  sortKey: SortKey
  setSortKey: Dispatch<SetStateAction<SortKey>>
  sortDir: 'asc' | 'desc'
  setSortDir: Dispatch<SetStateAction<'asc' | 'desc'>>
  currentPage: number
  setCurrentPage: Dispatch<SetStateAction<number>>
  searching?: boolean
  // an answer is on screen to count: the footer gives no 0 while the first one, or another namespace's, is read
  counted: boolean
  totalPages: number
  rowsPerPage: number
  tableContainerRef: RefObject<HTMLDivElement | null>
  tableBodyRef: RefObject<HTMLDivElement | null>
  theadRef: RefObject<HTMLTableSectionElement | null>
  firstRowRef: RefObject<HTMLTableRowElement | null>
  openDetail: (args: OpenDetailArgs) => void
  tr: (key: string, fallback: string, options?: Record<string, any>) => string
  /** the check column of a bulk choice; none for a person who may do no bulk action */
  bulk?: BulkColumn<PodListRow> | null
}

export function PodTable({
  pagedPods,
  sortedPodsLength,
  isLoadingPods,
  showNamespaceColumn,
  sortKey,
  setSortKey,
  sortDir,
  setSortDir,
  currentPage,
  setCurrentPage,
  searching,
  counted,
  totalPages,
  rowsPerPage,
  tableContainerRef,
  tableBodyRef,
  theadRef,
  firstRowRef,
  openDetail,
  tr,
  bulk,
}: Props) {
  const columns = (showNamespaceColumn ? 8 : 7) + (bulk ? 1 : 0)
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
    return sortDir === 'asc'
      ? <ChevronUp className="w-3.5 h-3.5 text-slate-300" />
      : <ChevronDown className="w-3.5 h-3.5 text-slate-300" />
  }

  return (
    <div ref={tableContainerRef} className="card flex-1 min-h-0 flex flex-col">
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <table className="w-full text-sm min-w-[980px] table-fixed">
          <thead ref={theadRef} className="text-slate-400">
            <tr>
              {bulk && <BulkHeadCell column={bulk} />}
              {showNamespaceColumn && (
                <th data-col="namespace" className="col-low text-left py-3 px-4 w-[140px]">
                  {tr('pods.table.namespace', 'Namespace')}
                </th>
              )}
              <th className="text-left py-3 px-4 w-[260px] cursor-pointer" {...sortHead('name')}>
                <SortButton>
                  {tr('pods.table.name', 'Name')}{renderSortIcon('name')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[100px] cursor-pointer" {...sortHead('ready')}>
                <SortButton>
                  {tr('pods.table.ready', 'Ready')}{renderSortIcon('ready')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[180px] cursor-pointer" {...sortHead('status')}>
                <SortButton>
                  {tr('pods.table.status', 'Status')}{renderSortIcon('status')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[100px] cursor-pointer" {...sortHead('restarts')}>
                <SortButton>
                  {tr('pods.table.restarts', 'Restarts')}{renderSortIcon('restarts')}
                </SortButton>
              </th>
              <th className="col-low text-left py-3 px-4 w-[140px] cursor-pointer" {...sortHead('pod_ip')}>
                <SortButton>
                  {tr('pods.table.podIp', 'Pod IP')}{renderSortIcon('pod_ip')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[170px] cursor-pointer" {...sortHead('node_name')}>
                <SortButton>
                  {tr('pods.table.node', 'Node')}{renderSortIcon('node_name')}
                </SortButton>
              </th>
              <th className="col-low text-left py-3 px-4 w-[100px] cursor-pointer" {...sortHead('age')}>
                <SortButton>
                  {tr('pods.table.age', 'Age')}{renderSortIcon('age')}
                </SortButton>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700">
            {pagedPods.map((pod, idx) => {
              const displayStatus = pod.status || '-'
              return (
                <tr
                  ref={idx === 0 ? firstRowRef : undefined}
                  key={`${pod.namespace}/${pod.name}`}
                  className="text-slate-200 hover:bg-slate-800/60 cursor-pointer"
                  {...openOnPress(() => openDetail({
                    kind: 'Pod',
                    name: pod.name,
                    namespace: pod.namespace,
                    rawJson: pod as unknown as Record<string, unknown>,
                  }))}
                >
                  {bulk && <BulkCell column={bulk} row={pod} />}
                  {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={pod.namespace}>{pod.namespace}</td>}
                  <td className="py-3 px-4 font-medium text-ink"><span className="block truncate">{pod.name}</span></td>
                  <td className="py-3 px-4 text-xs font-mono">{pod.ready || '-'}</td>
                  <td className="py-3 px-4">
                    {runningNotReady(pod) ? (
                      <span className="badge badge-warning" title={tr('pods.table.notReadyHint', 'Not ready ({{ready}})', { ready: pod.ready })} data-testid="pod-status-not-ready">
                        {displayStatus}
                      </span>
                    ) : (
                      <span className={`badge ${getStatusColor(displayStatus)}`}>{displayStatus}</span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-xs font-mono">{pod.restart_count ?? 0}</td>
                  <td className="col-low py-3 px-4 text-xs font-mono"><span className="block truncate">{pod.pod_ip || '-'}</span></td>
                  <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{pod.node_name || '-'}</span></td>
                  <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(pod.created_at)}</td>
                </tr>
              )
            })}
            {isLoadingPods && (
              <tr>
                <td colSpan={columns} className="py-10 px-4 text-center text-slate-400">
                  <div className="inline-flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    
                    <Trans i18nKey="common.loading" />
                  </div>
                </td>
              </tr>
            )}

            {sortedPodsLength === 0 && !isLoadingPods && (
              <TableEmptyRow colSpan={columns} resource="pods" searching={searching} />
            )}
          </tbody>
          <AdaptiveTableFillerRows count={rowsPerPage - pagedPods.length} columnCount={columns} />
        </table>
      </div>
      <ListPager columnsId="workloads/pods" currentPage={currentPage} totalPages={totalPages} total={sortedPodsLength} counted={counted} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </div>
  )
}
