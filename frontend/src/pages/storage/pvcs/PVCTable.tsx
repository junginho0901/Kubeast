// PersistentVolumeClaims 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/storage/PersistentVolumeClaims.tsx 의 table JSX (sort
// header + tbody + 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable
// 의 ref/rowsPerPage 는 부모에서 hook 호출 후 props 로 전달.
// 9 컬럼 (namespace + name + status + storageClass + volume + requested +
// capacity + accessModes + age) 모두 sortable. min-w-[1360px].
// status badge: bound=success / pending=warning / lost=error.

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { PVCInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import { formatAge, pvcToRawJson, type SortKey, statusBadgeTone } from './pvcHelpers'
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
  pagedPVCs: PVCInfo[]
  sortedPVCsLength: number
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

export function PVCTable({
  pagedPVCs,
  sortedPVCsLength,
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
        <Table minWidth={1360} fixed>
          <TableHead ref={theadRef}>
            <tr>
              {showNamespaceColumn && (
                <Th low width={140} {...sortHead('namespace')} sort={sortKey === 'namespace' && sortDir}>{tr('pvcs.table.namespace', 'Namespace')}</Th>
              )}
              <Th width={220} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('pvcs.table.name', 'Name')}</Th>
              <Th width={120} {...sortHead('status')} sort={sortKey === 'status' && sortDir}>{tr('pvcs.table.status', 'Status')}</Th>
              <Th width={180} {...sortHead('storageClass')} sort={sortKey === 'storageClass' && sortDir}>{tr('pvcs.table.storageClass', 'StorageClass')}</Th>
              <Th width={220} {...sortHead('volume')} sort={sortKey === 'volume' && sortDir}>{tr('pvcs.table.volume', 'Volume')}</Th>
              <Th width={120} {...sortHead('requested')} sort={sortKey === 'requested' && sortDir}>{tr('pvcs.table.requested', 'Requested')}</Th>
              <Th width={120} {...sortHead('capacity')} sort={sortKey === 'capacity' && sortDir}>{tr('pvcs.table.capacity', 'Capacity')}</Th>
              <Th width={170} className="col-optional" {...sortHead('accessModes')} sort={sortKey === 'accessModes' && sortDir}>{tr('pvcs.table.accessModes', 'Access modes')}</Th>
              <Th low width={90} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('pvcs.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedPVCs.map((pvc, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${pvc.namespace}/${pvc.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'PersistentVolumeClaim',
                  name: pvc.name,
                  namespace: pvc.namespace,
                  rawJson: pvcToRawJson(pvc),
                }))}
              >
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={pvc.namespace}>{pvc.namespace}</td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{pvc.name}</span></td>
                <td className="py-3 px-4">
                  <Badge tone={statusBadgeTone(pvc.status)}>
                    {pvc.status || '-'}
                  </Badge>
                </td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{pvc.storage_class || '-'}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{pvc.volume_name || '-'}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{pvc.requested || '-'}</td>
                <td className="py-3 px-4 text-xs font-mono">{pvc.capacity || '-'}</td>
                <td className="col-optional py-3 px-4 text-xs"><span className="block truncate">{(pvc.access_modes || []).join(', ') || '-'}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(pvc.created_at)}</td>
              </tr>
            ))}
            {isLoading && (
              <TableSkeletonRows columns={showNamespaceColumn ? 9 : 8} label={tr('common.loading', 'Loading…')} />
            )}

            {sortedPVCsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 9 : 8} resource="pvcs" searching={searching} />
            )}
          </TableBody>
            <TableFillerRows count={rowsPerPage - pagedPVCs.length} columnCount={8 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>

      <ListPager columnsId="storage/pvcs" currentPage={currentPage} totalPages={totalPages} total={sortedPVCsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
