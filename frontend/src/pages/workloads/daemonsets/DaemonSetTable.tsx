// DaemonSet 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/workloads/DaemonSets.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import { ChevronDown, ChevronUp, Loader2 } from 'lucide-react'
import type { DaemonSetInfo } from '@/services/api'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import {
  formatAge,
  getDaemonSetStatusColor,
  daemonSetToWorkloadRawJson,
  type SortKey,
} from './daemonSetHelpers'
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
  rawJson?: Record<string, unknown>
}

interface Props {
  pagedDaemonSets: DaemonSetInfo[]
  sortedDaemonSetsLength: number
  isLoading: boolean
  showNamespaceColumn: boolean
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
  /** the check column of a bulk choice; none for a person who may do no bulk action */
  bulk?: BulkColumn<DaemonSetInfo> | null
}

export function DaemonSetTable({
  pagedDaemonSets,
  sortedDaemonSetsLength,
  isLoading,
  showNamespaceColumn,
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

  const rowActions = useWorkloadRowActions('DaemonSet')
  const columnCount = 10 + (showNamespaceColumn ? 1 : 0) + (rowActions.column ? 1 : 0) + (bulk ? 1 : 0)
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
        <table className="w-full text-sm min-w-[1320px] table-fixed">
          <thead ref={theadRef} className="text-slate-400">
            <tr>
              {bulk && <BulkHeadCell column={bulk} />}
              {showNamespaceColumn && (
                <th data-col="namespace" className="col-low text-left py-3 px-4 w-[140px]">{tr('daemonsets.table.namespace', 'Namespace')}</th>
              )}
              <th className="text-left py-3 px-4 w-[220px] cursor-pointer" {...sortHead('name')}>
                <SortButton>
                  {tr('daemonsets.table.name', 'Name')}{renderSortIcon('name')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[90px] cursor-pointer" {...sortHead('ready')}>
                <SortButton>
                  {tr('daemonsets.table.ready', 'Ready')}{renderSortIcon('ready')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[90px] cursor-pointer" {...sortHead('current')}>
                <SortButton>
                  {tr('daemonsets.table.current', 'Current')}{renderSortIcon('current')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[90px] cursor-pointer" {...sortHead('desired')}>
                <SortButton>
                  {tr('daemonsets.table.desired', 'Desired')}{renderSortIcon('desired')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[95px] cursor-pointer" {...sortHead('updated')}>
                <SortButton>
                  {tr('daemonsets.table.updated', 'Updated')}{renderSortIcon('updated')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[100px] cursor-pointer" {...sortHead('available')}>
                <SortButton>
                  {tr('daemonsets.table.available', 'Available')}{renderSortIcon('available')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[130px] cursor-pointer" {...sortHead('status')}>
                <SortButton>
                  {tr('daemonsets.table.status', 'Status')}{renderSortIcon('status')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[200px]">{tr('daemonsets.table.nodeSelector', 'Node selector')}</th>
              <th className="col-optional text-left py-3 px-4 w-[230px] cursor-pointer" {...sortHead('images')}>
                <SortButton>
                  {tr('daemonsets.table.images', 'Images')}{renderSortIcon('images')}
                </SortButton>
              </th>
              <th className="col-low text-left py-3 px-4 w-[90px] cursor-pointer whitespace-nowrap" {...sortHead('age')}>
                <SortButton>
                  {tr('daemonsets.table.age', 'Age')}{renderSortIcon('age')}
                </SortButton>
              </th>
              {rowActions.column && <WorkloadRowMenuHead />}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700">
            {pagedDaemonSets.map((daemonset, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${daemonset.namespace}/${daemonset.name}`}
                className="text-slate-200 hover:bg-slate-800/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'DaemonSet',
                  name: daemonset.name,
                  namespace: daemonset.namespace,
                  rawJson: daemonSetToWorkloadRawJson(daemonset),
                }))}
              >
                {bulk && <BulkCell column={bulk} row={daemonset} />}
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={daemonset.namespace}>{daemonset.namespace}</td>}
                <td className="py-3 px-4 font-medium text-ink"><span className="block truncate">{daemonset.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{daemonset.ready}/{daemonset.desired}</td>
                <td className="py-3 px-4 text-xs font-mono">{daemonset.current}</td>
                <td className="py-3 px-4 text-xs font-mono">{daemonset.desired}</td>
                <td className="py-3 px-4 text-xs font-mono">{daemonset.updated}</td>
                <td className="py-3 px-4 text-xs font-mono">{daemonset.available}</td>
                <td className="py-3 px-4">
                  <span className={`badge ${getDaemonSetStatusColor(daemonset.status)}`} title={workloadStatusTitle(daemonset.status)}>{workloadStatusLabel(tr, daemonset.status)}</span>
                </td>
                <td className="py-3 px-4 text-xs font-mono">
                  <span className="block truncate">
                    {Object.entries(daemonset.node_selector || {}).map(([k, v]) => `${k}=${v}`).join(', ') || '-'}
                  </span>
                </td>
                <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate">{(daemonset.images || []).join(', ') || '-'}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(daemonset.created_at)}</td>
                {rowActions.column && (
                  <td className="py-2 px-4 text-right">
                    {rowActions.rowHasMenu(daemonset.namespace) && <WorkloadRowMenu kind="DaemonSet" name={daemonset.name} actions={rowActions.actions} onPick={rowActions.pick(daemonset.namespace, daemonset.name)} />}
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

            {sortedDaemonSetsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={columnCount} resource="daemonsets" searching={searching} />
            )}
          </tbody>
            <AdaptiveTableFillerRows count={rowsPerPage - pagedDaemonSets.length} columnCount={columnCount} />
        </table>
        {rowActions.element}
      </div>
      <ListPager columnsId="workloads/daemonsets" currentPage={currentPage} totalPages={totalPages} total={sortedDaemonSetsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </div>
  )
}
