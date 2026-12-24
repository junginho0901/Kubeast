// ReplicaSet 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/workloads/ReplicaSets.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { ReplicaSetInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import {
  formatAge,
  getReplicaSetStatusColor,
  replicaSetOwner,
  replicaSetToWorkloadRawJson,
  type SortKey,
} from './replicaSetHelpers'
import { workloadStatusLabel, workloadStatusTitle } from '@/utils/workloadStatus'
import { openOnPress } from '@/components/openOnPress'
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
  pagedReplicaSets: ReplicaSetInfo[]
  sortedReplicaSetsLength: number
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
}

export function ReplicaSetTable({
  pagedReplicaSets,
  sortedReplicaSetsLength,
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
  return (
    <Card ref={tableContainerRef} fill>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table minWidth={1480} fixed>
          <TableHead ref={theadRef}>
            <tr>
              {showNamespaceColumn && <Th data-col="namespace" low width={140}>{tr('replicasets.table.namespace', 'Namespace')}</Th>}
              <Th width={220} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('replicasets.table.name', 'Name')}</Th>
              <Th width={90} {...sortHead('current')} sort={sortKey === 'current' && sortDir}>{tr('replicasets.table.current', 'Current')}</Th>
              <Th width={90} {...sortHead('desired')} sort={sortKey === 'desired' && sortDir}>{tr('replicasets.table.desired', 'Desired')}</Th>
              <Th width={90} {...sortHead('ready')} sort={sortKey === 'ready' && sortDir}>{tr('replicasets.table.ready', 'Ready')}</Th>
              <Th width={100} {...sortHead('available')} sort={sortKey === 'available' && sortDir}>{tr('replicasets.table.available', 'Available')}</Th>
              <Th width={130} {...sortHead('status')} sort={sortKey === 'status' && sortDir}>{tr('replicasets.table.status', 'Status')}</Th>
              <Th width={220} {...sortHead('containers')} sort={sortKey === 'containers' && sortDir}>{tr('replicasets.table.containers', 'Containers')}</Th>
              <Th width={230} className="col-optional" {...sortHead('images')} sort={sortKey === 'images' && sortDir}>{tr('replicasets.table.images', 'Images')}</Th>
              <Th width={180} className="col-optional" {...sortHead('selector')} sort={sortKey === 'selector' && sortDir}>{tr('replicasets.table.selector', 'Selector')}</Th>
              <Th width={160} className="col-optional">{tr('replicasets.table.owner', 'Owner')}</Th>
              <Th low width={90} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('replicasets.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedReplicaSets.map((rs, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${rs.namespace}/${rs.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'ReplicaSet',
                  name: rs.name,
                  namespace: rs.namespace,
                  rawJson: replicaSetToWorkloadRawJson(rs),
                }))}
              >
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={rs.namespace}>{rs.namespace}</td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{rs.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{rs.current_replicas ?? 0}</td>
                <td className="py-3 px-4 text-xs font-mono">{rs.replicas ?? 0}</td>
                <td className="py-3 px-4 text-xs font-mono">{rs.ready_replicas ?? 0}</td>
                <td className="py-3 px-4 text-xs font-mono">{rs.available_replicas ?? 0}</td>
                <td className="py-3 px-4"><Badge tone={getReplicaSetStatusColor(rs.status)} title={workloadStatusTitle(rs.status)}>{workloadStatusLabel(tr, rs.status)}</Badge></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{(rs.containers || []).join(', ') || '-'}</span></td>
                <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate">{(rs.images || [rs.image]).filter(Boolean).join(', ') || '-'}</span></td>
                <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate">{Object.entries(rs.selector || {}).map(([k, v]) => `${k}=${v}`).join(', ') || '-'}</span></td>
                <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate">{replicaSetOwner(rs)}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(rs.created_at)}</td>
              </tr>
            ))}
            {isLoading && (
              <TableSkeletonRows columns={showNamespaceColumn ? 12 : 11} label={tr('common.loading', 'Loading…')} />
            )}

            {sortedReplicaSetsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 12 : 11} resource="replicasets" searching={searching} />
            )}
          </TableBody>
            <TableFillerRows count={rowsPerPage - pagedReplicaSets.length} columnCount={11 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>

      <ListPager columnsId="workloads/replicasets" currentPage={currentPage} totalPages={totalPages} total={sortedReplicaSetsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
