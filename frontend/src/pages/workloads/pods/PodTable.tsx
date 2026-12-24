// Pod 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/workloads/Pods.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { PodListRow } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import { formatAge, getStatusColor, runningNotReady, type SortKey } from './podHelpers'
import { openOnPress } from '@/components/openOnPress'
import { BulkCell, BulkHeadCell, type BulkColumn } from '@/components/bulk/BulkCheck'
import { sortHeaderProps } from '@/components/sortHeaderProps'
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
  return (
    <Card ref={tableContainerRef} fill>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table minWidth={980} fixed>
          <TableHead ref={theadRef}>
            <tr>
              {bulk && <BulkHeadCell column={bulk} />}
              {showNamespaceColumn && (
                <Th data-col="namespace" low width={140}>
                  {tr('pods.table.namespace', 'Namespace')}
                </Th>
              )}
              <Th width={260} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('pods.table.name', 'Name')}</Th>
              <Th width={100} {...sortHead('ready')} sort={sortKey === 'ready' && sortDir}>{tr('pods.table.ready', 'Ready')}</Th>
              <Th width={180} {...sortHead('status')} sort={sortKey === 'status' && sortDir}>{tr('pods.table.status', 'Status')}</Th>
              <Th width={100} {...sortHead('restarts')} sort={sortKey === 'restarts' && sortDir}>{tr('pods.table.restarts', 'Restarts')}</Th>
              <Th low width={140} {...sortHead('pod_ip')} sort={sortKey === 'pod_ip' && sortDir}>{tr('pods.table.podIp', 'Pod IP')}</Th>
              <Th width={170} {...sortHead('node_name')} sort={sortKey === 'node_name' && sortDir}>{tr('pods.table.node', 'Node')}</Th>
              <Th low width={100} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('pods.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedPods.map((pod, idx) => {
              const displayStatus = pod.status || '-'
              return (
                <tr
                  ref={idx === 0 ? firstRowRef : undefined}
                  key={`${pod.namespace}/${pod.name}`}
                  className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                  {...openOnPress(() => openDetail({
                    kind: 'Pod',
                    name: pod.name,
                    namespace: pod.namespace,
                    rawJson: pod as unknown as Record<string, unknown>,
                  }))}
                >
                  {bulk && <BulkCell column={bulk} row={pod} />}
                  {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={pod.namespace}>{pod.namespace}</td>}
                  <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{pod.name}</span></td>
                  <td className="py-3 px-4 text-xs font-mono">{pod.ready || '-'}</td>
                  <td className="py-3 px-4">
                    {runningNotReady(pod) ? (
                      <Badge tone="warning" title={tr('pods.table.notReadyHint', 'Not ready ({{ready}})', { ready: pod.ready })} data-testid="pod-status-not-ready">
                        {displayStatus}
                      </Badge>
                    ) : (
                      <Badge tone={getStatusColor(displayStatus)}>{displayStatus}</Badge>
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
              <TableSkeletonRows columns={columns} label={tr('common.loading', 'Loading…')} />
            )}

            {sortedPodsLength === 0 && !isLoadingPods && (
              <TableEmptyRow colSpan={columns} resource="pods" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedPods.length} columnCount={columns} />
        </Table>
      </div>
      <ListPager columnsId="workloads/pods" currentPage={currentPage} totalPages={totalPages} total={sortedPodsLength} counted={counted} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
