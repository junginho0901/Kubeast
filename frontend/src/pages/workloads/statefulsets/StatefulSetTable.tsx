// StatefulSet 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/workloads/StatefulSets.tsx 의 table JSX (sort header +
// tbody + 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { StatefulSetInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import {
  formatAge,
  getStatusColor,
  type SortKey,
} from './statefulSetHelpers'
import { workloadStatusLabel, workloadStatusTitle } from '@/utils/workloadStatus'
import { openOnPress } from '@/components/openOnPress'
import { BulkCell, BulkHeadCell, type BulkColumn } from '@/components/bulk/BulkCheck'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { WorkloadRowMenu, WorkloadRowMenuHead } from '@/components/resource-detail/workload-actions/WorkloadRowMenu'
import { useWorkloadRowActions } from '@/components/resource-detail/workload-actions/useWorkloadActions'
import { Badge } from '@/components/ui/Badge'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { Card } from '@/components/ui/Card'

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
  const rowActions = useWorkloadRowActions('StatefulSet')
  const columnCount = 7 + (showNamespaceColumn ? 1 : 0) + (rowActions.column ? 1 : 0) + (bulk ? 1 : 0)

  return (
    <Card ref={tableContainerRef} fill>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table minWidth={1040} fixed>
          <TableHead ref={theadRef}>
            <tr>
              {bulk && <BulkHeadCell column={bulk} />}
              {showNamespaceColumn && <Th data-col="namespace" low width={150}>{tr('statefulsets.table.namespace', 'Namespace')}</Th>}
              <Th width={190} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('statefulsets.table.name', 'Name')}</Th>
              <Th width={90} {...sortHead('ready')} sort={sortKey === 'ready' && sortDir}>{tr('statefulsets.table.ready', 'Ready')}</Th>
              <Th width={110} {...sortHead('upToDate')} sort={sortKey === 'upToDate' && sortDir}>{tr('statefulsets.table.upToDate', 'Up to date')}</Th>
              <Th width={100} {...sortHead('available')} sort={sortKey === 'available' && sortDir}>{tr('statefulsets.table.available', 'Available')}</Th>
              <Th width={120} {...sortHead('status')} sort={sortKey === 'status' && sortDir}>{tr('statefulsets.table.status', 'Status')}</Th>
              <Th width={140} className="col-optional" {...sortHead('service')} sort={sortKey === 'service' && sortDir}>{tr('statefulsets.table.service', 'Service')}</Th>
              <Th low width={90} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('statefulsets.table.age', 'Age')}</Th>
              {rowActions.column && <WorkloadRowMenuHead />}
            </tr>
          </TableHead>
          <TableBody>
            {paged.map((sts: StatefulSetInfo, idx) => (
              <tr
                ref={idx === 0 ? firstRowRef : undefined}
                key={`${sts.namespace}/${sts.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({ kind: 'StatefulSet', name: sts.name, namespace: sts.namespace }))}
              >
                {bulk && <BulkCell column={bulk} row={sts} />}
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={sts.namespace}>{sts.namespace}</td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{sts.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{`${sts.ready_replicas ?? 0}/${sts.replicas ?? 0}`}</td>
                <td className="py-3 px-4 text-xs font-mono">{`${sts.updated_replicas ?? sts.current_replicas ?? 0}/${sts.replicas ?? 0}`}</td>
                <td className="py-3 px-4 text-xs font-mono">{sts.available_replicas ?? 0}</td>
                <td className="py-3 px-4">
                  <Badge tone={getStatusColor(sts.status)} title={workloadStatusTitle(sts.status)}>{workloadStatusLabel(tr, sts.status)}</Badge>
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
              <TableSkeletonRows columns={columnCount} label={tr('common.loading', 'Loading…')} />
            )}
            {!isLoading && paged.length === 0 && (
              <TableEmptyRow colSpan={columnCount} resource="statefulsets" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - paged.length} columnCount={columnCount} />
        </Table>
        {rowActions.element}
      </div>
      <ListPager columnsId="workloads/statefulsets" currentPage={currentPage} totalPages={totalPages} total={filteredLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
