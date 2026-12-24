// Deployment 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/workloads/Deployments.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { DeploymentInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import {
  formatAge,
  computeDeploymentStatus,
  getDeploymentStatusColor,
  deploymentToWorkloadRawJson,
  type SortKey,
} from './deploymentHelpers'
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
  pagedDeployments: DeploymentInfo[]
  sortedDeploymentsLength: number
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
  bulk?: BulkColumn<DeploymentInfo> | null
}

export function DeploymentTable({
  pagedDeployments,
  sortedDeploymentsLength,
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

  const rowActions = useWorkloadRowActions('Deployment')
  const columnCount = 7 + (showNamespaceColumn ? 1 : 0) + (rowActions.column ? 1 : 0) + (bulk ? 1 : 0)
  const sortHead = sortHeaderProps(sortKey, sortDir, handleSort)
  return (
    <Card ref={tableContainerRef} fill>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table minWidth={1040} fixed>
          <TableHead ref={theadRef}>
            <tr>
              {bulk && <BulkHeadCell column={bulk} />}
              {showNamespaceColumn && (
                <Th data-col="namespace" low width={150}>{tr('deployments.table.namespace', 'Namespace')}</Th>
              )}
              <Th width={220} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('deployments.table.name', 'Name')}</Th>
              <Th width={100} {...sortHead('ready')} sort={sortKey === 'ready' && sortDir}>{tr('deployments.table.ready', 'Ready')}</Th>
              <Th width={120} {...sortHead('updated')} sort={sortKey === 'updated' && sortDir}>{tr('deployments.table.updated', 'Up to date')}</Th>
              <Th width={110} {...sortHead('available')} sort={sortKey === 'available' && sortDir}>{tr('deployments.table.available', 'Available')}</Th>
              <Th width={130} {...sortHead('status')} sort={sortKey === 'status' && sortDir}>{tr('deployments.table.status', 'Status')}</Th>
              <Th width={240} className="col-optional" {...sortHead('image')} sort={sortKey === 'image' && sortDir}>{tr('deployments.table.image', 'Image')}</Th>
              <Th low width={100} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('deployments.table.age', 'Age')}</Th>
              {rowActions.column && <WorkloadRowMenuHead />}
            </tr>
          </TableHead>
          <TableBody>
            {pagedDeployments.map((dep, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${dep.namespace}/${dep.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'Deployment',
                  name: dep.name,
                  namespace: dep.namespace,
                  rawJson: deploymentToWorkloadRawJson(dep),
                }))}
              >
                {bulk && <BulkCell column={bulk} row={dep} />}
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={dep.namespace}>{dep.namespace}</td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{dep.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{dep.ready_replicas}/{dep.replicas}</td>
                <td className="py-3 px-4 text-xs font-mono">{dep.updated_replicas ?? 0}</td>
                <td className="py-3 px-4 text-xs font-mono">{dep.available_replicas ?? 0}</td>
                <td className="py-3 px-4">
                  <Badge tone={getDeploymentStatusColor(dep.status || computeDeploymentStatus(dep.replicas || 0, dep.ready_replicas || 0), dep)}
                    title={workloadStatusTitle(dep.status, dep.progressing_reason)}>
                    {workloadStatusLabel(tr, dep.status || computeDeploymentStatus(dep.replicas || 0, dep.ready_replicas || 0))}
                  </Badge>
                </td>
                <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate">{dep.image || '-'}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(dep.created_at)}</td>
                {rowActions.column && (
                  <td className="py-2 px-4 text-right">
                    {rowActions.rowHasMenu(dep.namespace) && <WorkloadRowMenu kind="Deployment" name={dep.name} actions={rowActions.actions} onPick={rowActions.pick(dep.namespace, dep.name)} />}
                  </td>
                )}
              </tr>
            ))}
            {isLoading && (
              <TableSkeletonRows columns={columnCount} label={tr('common.loading', 'Loading…')} />
            )}

            {sortedDeploymentsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={columnCount} resource="deployments" searching={searching} />
            )}
          </TableBody>
            <TableFillerRows count={rowsPerPage - pagedDeployments.length} columnCount={columnCount} />
        </Table>
      {rowActions.element}
      </div>
      <ListPager columnsId="workloads/deployments" currentPage={currentPage} totalPages={totalPages} total={sortedDeploymentsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
