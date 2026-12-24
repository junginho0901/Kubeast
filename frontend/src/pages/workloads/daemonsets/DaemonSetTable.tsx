// DaemonSet 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/workloads/DaemonSets.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { DaemonSetInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import {
  formatAge,
  getDaemonSetStatusColor,
  daemonSetToWorkloadRawJson,
  type SortKey,
} from './daemonSetHelpers'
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
  return (
    <Card ref={tableContainerRef} fill>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table minWidth={1320} fixed>
          <TableHead ref={theadRef}>
            <tr>
              {bulk && <BulkHeadCell column={bulk} />}
              {showNamespaceColumn && (
                <Th data-col="namespace" low width={140}>{tr('daemonsets.table.namespace', 'Namespace')}</Th>
              )}
              <Th width={220} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('daemonsets.table.name', 'Name')}</Th>
              <Th width={90} {...sortHead('ready')} sort={sortKey === 'ready' && sortDir}>{tr('daemonsets.table.ready', 'Ready')}</Th>
              <Th width={90} {...sortHead('current')} sort={sortKey === 'current' && sortDir}>{tr('daemonsets.table.current', 'Current')}</Th>
              <Th width={90} {...sortHead('desired')} sort={sortKey === 'desired' && sortDir}>{tr('daemonsets.table.desired', 'Desired')}</Th>
              <Th width={95} {...sortHead('updated')} sort={sortKey === 'updated' && sortDir}>{tr('daemonsets.table.updated', 'Up to date')}</Th>
              <Th width={100} {...sortHead('available')} sort={sortKey === 'available' && sortDir}>{tr('daemonsets.table.available', 'Available')}</Th>
              <Th width={130} {...sortHead('status')} sort={sortKey === 'status' && sortDir}>{tr('daemonsets.table.status', 'Status')}</Th>
              <Th width={200}>{tr('daemonsets.table.nodeSelector', 'Node selector')}</Th>
              <Th width={230} className="col-optional" {...sortHead('images')} sort={sortKey === 'images' && sortDir}>{tr('daemonsets.table.images', 'Images')}</Th>
              <Th low width={90} className="whitespace-nowrap" {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('daemonsets.table.age', 'Age')}</Th>
              {rowActions.column && <WorkloadRowMenuHead />}
            </tr>
          </TableHead>
          <TableBody>
            {pagedDaemonSets.map((daemonset, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${daemonset.namespace}/${daemonset.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'DaemonSet',
                  name: daemonset.name,
                  namespace: daemonset.namespace,
                  rawJson: daemonSetToWorkloadRawJson(daemonset),
                }))}
              >
                {bulk && <BulkCell column={bulk} row={daemonset} />}
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={daemonset.namespace}>{daemonset.namespace}</td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{daemonset.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{daemonset.ready}/{daemonset.desired}</td>
                <td className="py-3 px-4 text-xs font-mono">{daemonset.current}</td>
                <td className="py-3 px-4 text-xs font-mono">{daemonset.desired}</td>
                <td className="py-3 px-4 text-xs font-mono">{daemonset.updated}</td>
                <td className="py-3 px-4 text-xs font-mono">{daemonset.available}</td>
                <td className="py-3 px-4">
                  <Badge tone={getDaemonSetStatusColor(daemonset.status)} title={workloadStatusTitle(daemonset.status)}>{workloadStatusLabel(tr, daemonset.status)}</Badge>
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
              <TableSkeletonRows columns={columnCount} label={tr('common.loading', 'Loading…')} />
            )}

            {sortedDaemonSetsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={columnCount} resource="daemonsets" searching={searching} />
            )}
          </TableBody>
            <TableFillerRows count={rowsPerPage - pagedDaemonSets.length} columnCount={columnCount} />
        </Table>
        {rowActions.element}
      </div>
      <ListPager columnsId="workloads/daemonsets" currentPage={currentPage} totalPages={totalPages} total={sortedDaemonSetsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
