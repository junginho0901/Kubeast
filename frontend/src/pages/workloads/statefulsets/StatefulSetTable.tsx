// StatefulSet 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/workloads/StatefulSets.tsx 의 table JSX (sort header +
// tbody + 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import { ChevronDown, ChevronUp, Loader2 } from 'lucide-react'
import type { StatefulSetInfo } from '@/services/api'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import {
  formatAge,
  getStatusColor,
  type SortKey,
} from './statefulSetHelpers'
import { workloadStatusLabel, workloadStatusTitle } from '@/utils/workloadStatus'
import { Trans } from 'react-i18next'
import { openOnPress } from '@/components/openOnPress'
import { BulkCell, BulkHeadCell, type BulkColumn } from '@/components/bulk/BulkCheck'
import { SortButton } from '@/components/SortButton'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { WorkloadRowMenu, WorkloadRowMenuHead } from '@/components/resource-detail/workload-actions/WorkloadRowMenu'
import { useWorkloadRowActions } from '@/components/resource-detail/workload-actions/useWorkloadActions'

interface OpenDetailArgs {
  kind: string
  name: string
  namespace: string
}

interface Props {
  paged: StatefulSetInfo[]
  filteredLength: number
  isLoading: boolean
  showNamespaceColumn: boolean
  sortKey: SortKey
  setSortKey: Dispatch<SetStateAction<SortKey>>
  sortDir: 'asc' | 'desc'
  setSortDir: Dispatch<SetStateAction<'asc' | 'desc'>>
  currentPage: number
  setCurrentPage: Dispatch<SetStateAction<number>>
  totalPages: number
  rowsPerPage: number
  tableContainerRef: RefObject<HTMLDivElement | null>
  tableBodyRef: RefObject<HTMLDivElement | null>
  theadRef: RefObject<HTMLTableSectionElement | null>
  firstRowRef: RefObject<HTMLTableRowElement | null>
  searching: boolean
  openDetail: (args: OpenDetailArgs) => void
  tr: (key: string, fallback: string, options?: Record<string, any>) => string
  /** the check column of a bulk choice; none for a person who may do no bulk action */
  bulk?: BulkColumn<StatefulSetInfo> | null
}

export function StatefulSetTable({
  paged,
  filteredLength,
  isLoading,
  showNamespaceColumn,
  sortKey,
  setSortKey,
  sortDir,
  setSortDir,
  currentPage,
  setCurrentPage,
  totalPages,
  rowsPerPage,
  tableContainerRef,
  tableBodyRef,
  theadRef,
  firstRowRef,
  searching,
  openDetail,
  tr,
  bulk,
}: Props) {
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

  const rowActions = useWorkloadRowActions('StatefulSet')
  const columnCount = 7 + (showNamespaceColumn ? 1 : 0) + (rowActions.column ? 1 : 0) + (bulk ? 1 : 0)

  return (
    <div ref={tableContainerRef} className="card flex-1 min-h-0 flex flex-col">
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <table className="w-full text-sm min-w-[1040px] table-fixed">
          <thead ref={theadRef} className="text-slate-400">
            <tr>
              {bulk && <BulkHeadCell column={bulk} />}
              {showNamespaceColumn && <th data-col="namespace" className="col-low text-left py-3 px-4 w-[150px]">{tr('statefulsets.table.namespace', 'Namespace')}</th>}
              <th className="text-left py-3 px-4 w-[190px] cursor-pointer" {...sortHead('name')}>
                <SortButton>{tr('statefulsets.table.name', 'Name')}{renderSortIcon('name')}</SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[90px] cursor-pointer" {...sortHead('ready')}>
                <SortButton>{tr('statefulsets.table.ready', 'Ready')}{renderSortIcon('ready')}</SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[110px] cursor-pointer" {...sortHead('upToDate')}>
                <SortButton>{tr('statefulsets.table.upToDate', 'Up to date')}{renderSortIcon('upToDate')}</SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[100px] cursor-pointer" {...sortHead('available')}>
                <SortButton>{tr('statefulsets.table.available', 'Available')}{renderSortIcon('available')}</SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[120px] cursor-pointer" {...sortHead('status')}>
                <SortButton>{tr('statefulsets.table.status', 'Status')}{renderSortIcon('status')}</SortButton>
              </th>
              <th className="col-optional text-left py-3 px-4 w-[140px] cursor-pointer" {...sortHead('service')}>
                <SortButton>{tr('statefulsets.table.service', 'Service')}{renderSortIcon('service')}</SortButton>
              </th>
              <th className="col-low text-left py-3 px-4 w-[90px] cursor-pointer" {...sortHead('age')}>
                <SortButton>{tr('statefulsets.table.age', 'Age')}{renderSortIcon('age')}</SortButton>
              </th>
              {rowActions.column && <WorkloadRowMenuHead />}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700">
            {paged.map((sts: StatefulSetInfo, idx) => (
              <tr
                ref={idx === 0 ? firstRowRef : undefined}
                key={`${sts.namespace}/${sts.name}`}
                className="text-slate-200 hover:bg-slate-800/60 cursor-pointer"
                {...openOnPress(() => openDetail({ kind: 'StatefulSet', name: sts.name, namespace: sts.namespace }))}
              >
                {bulk && <BulkCell column={bulk} row={sts} />}
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={sts.namespace}>{sts.namespace}</td>}
                <td className="py-3 px-4 font-medium text-ink"><span className="block truncate">{sts.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{`${sts.ready_replicas ?? 0}/${sts.replicas ?? 0}`}</td>
                <td className="py-3 px-4 text-xs font-mono">{`${sts.updated_replicas ?? sts.current_replicas ?? 0}/${sts.replicas ?? 0}`}</td>
                <td className="py-3 px-4 text-xs font-mono">{sts.available_replicas ?? 0}</td>
                <td className="py-3 px-4">
                  <span className={`badge ${getStatusColor(sts.status)}`} title={workloadStatusTitle(sts.status)}>{workloadStatusLabel(tr, sts.status)}</span>
                </td>
                <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate">{sts.service_name || '-'}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(sts.created_at)}</td>
                {rowActions.column && (
                  <td className="py-2 px-4 text-right">
                    {rowActions.rowHasMenu(sts.namespace) && <WorkloadRowMenu kind="StatefulSet" name={sts.name} actions={rowActions.actions} onPick={rowActions.pick(sts.namespace, sts.name)} />}
                  </td>
                )}
              </tr>
            ))}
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
            {!isLoading && paged.length === 0 && (
              <TableEmptyRow colSpan={columnCount} resource="statefulsets" searching={searching} />
            )}
          </tbody>
          <AdaptiveTableFillerRows count={rowsPerPage - paged.length} columnCount={columnCount} />
        </table>
        {rowActions.element}
      </div>
      <ListPager columnsId="workloads/statefulsets" currentPage={currentPage} totalPages={totalPages} total={filteredLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </div>
  )
}
