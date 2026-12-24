// Deployment 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/workloads/Deployments.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import { ChevronDown, ChevronUp, Loader2 } from 'lucide-react'
import type { DeploymentInfo } from '@/services/api'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import {
  formatAge,
  computeDeploymentStatus,
  getDeploymentStatusColor,
  deploymentToWorkloadRawJson,
  type SortKey,
} from './deploymentHelpers'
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
  const renderSortIcon = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) return null
    return sortDir === 'asc'
      ? <ChevronUp className="w-3.5 h-3.5 text-slate-300" />
      : <ChevronDown className="w-3.5 h-3.5 text-slate-300" />
  }

  return (
    <div ref={tableContainerRef} className="card flex-1 min-h-0 flex flex-col">
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <table className="w-full text-sm min-w-[1040px] table-fixed">
          <thead ref={theadRef} className="text-slate-400">
            <tr>
              {bulk && <BulkHeadCell column={bulk} />}
              {showNamespaceColumn && (
                <th data-col="namespace" className="col-low text-left py-3 px-4 w-[150px]">{tr('deployments.table.namespace', 'Namespace')}</th>
              )}
              <th className="text-left py-3 px-4 w-[220px] cursor-pointer" {...sortHead('name')}>
                <SortButton>
                  {tr('deployments.table.name', 'Name')}{renderSortIcon('name')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[100px] cursor-pointer" {...sortHead('ready')}>
                <SortButton>
                  {tr('deployments.table.ready', 'Ready')}{renderSortIcon('ready')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[120px] cursor-pointer" {...sortHead('updated')}>
                <SortButton>
                  {tr('deployments.table.updated', 'Up to date')}{renderSortIcon('updated')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[110px] cursor-pointer" {...sortHead('available')}>
                <SortButton>
                  {tr('deployments.table.available', 'Available')}{renderSortIcon('available')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[130px] cursor-pointer" {...sortHead('status')}>
                <SortButton>
                  {tr('deployments.table.status', 'Status')}{renderSortIcon('status')}
                </SortButton>
              </th>
              <th className="col-optional text-left py-3 px-4 w-[240px] cursor-pointer" {...sortHead('image')}>
                <SortButton>
                  {tr('deployments.table.image', 'Image')}{renderSortIcon('image')}
                </SortButton>
              </th>
              <th className="col-low text-left py-3 px-4 w-[100px] cursor-pointer" {...sortHead('age')}>
                <SortButton>
                  {tr('deployments.table.age', 'Age')}{renderSortIcon('age')}
                </SortButton>
              </th>
              {rowActions.column && <WorkloadRowMenuHead />}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700">
            {pagedDeployments.map((dep, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${dep.namespace}/${dep.name}`}
                className="text-slate-200 hover:bg-slate-800/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'Deployment',
                  name: dep.name,
                  namespace: dep.namespace,
                  rawJson: deploymentToWorkloadRawJson(dep),
                }))}
              >
                {bulk && <BulkCell column={bulk} row={dep} />}
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={dep.namespace}>{dep.namespace}</td>}
                <td className="py-3 px-4 font-medium text-ink"><span className="block truncate">{dep.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{dep.ready_replicas}/{dep.replicas}</td>
                <td className="py-3 px-4 text-xs font-mono">{dep.updated_replicas ?? 0}</td>
                <td className="py-3 px-4 text-xs font-mono">{dep.available_replicas ?? 0}</td>
                <td className="py-3 px-4">
                  <span
                    className={`badge ${getDeploymentStatusColor(dep.status || computeDeploymentStatus(dep.replicas || 0, dep.ready_replicas || 0), dep)}`}
                    title={workloadStatusTitle(dep.status, dep.progressing_reason)}
                  >
                    {workloadStatusLabel(tr, dep.status || computeDeploymentStatus(dep.replicas || 0, dep.ready_replicas || 0))}
                  </span>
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
              <tr>
                <td colSpan={columnCount} className="py-10 px-4 text-center text-slate-400">
                  <div className="inline-flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    
                    <Trans i18nKey="common.loading" />
                  </div>
                </td>
              </tr>
            )}

            {sortedDeploymentsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={columnCount} resource="deployments" searching={searching} />
            )}
          </tbody>
            <AdaptiveTableFillerRows count={rowsPerPage - pagedDeployments.length} columnCount={columnCount} />
        </table>
      {rowActions.element}
      </div>
      <ListPager columnsId="workloads/deployments" currentPage={currentPage} totalPages={totalPages} total={sortedDeploymentsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </div>
  )
}
