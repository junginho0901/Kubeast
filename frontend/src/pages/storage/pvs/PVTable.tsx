// PersistentVolumes 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/storage/PersistentVolumes.tsx 의 table JSX (sort header
// + tbody + 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/
// rowsPerPage 는 부모에서 hook 호출 후 props 로 전달.
// cluster-scoped 라 namespace 컬럼 없음. **11 컬럼 모두 sortable** (가장 많은
// 컬럼 수): name/status/storageClass/capacity/accessModes/reclaimPolicy/
// claim/volumeMode/source/reason/age. min-w-[1400px].

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { PVInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import {
  claimToText,
  formatAge,
  pvToRawJson,
  statusBadgeTone,
  type SortKey,
} from './pvHelpers'
import { openOnPress } from '@/components/openOnPress'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { Badge } from '@/components/ui/Badge'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { Card } from '@/components/ui/Card'

interface OpenDetailArgs {
  kind: string
  name: string
  rawJson?: Record<string, unknown>
}

interface Props {
  pagedPVs: PVInfo[]
  sortedPVsLength: number
  isLoading: boolean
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

export function PVTable({
  pagedPVs,
  sortedPVsLength,
  isLoading,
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
        <Table minWidth={1400} fixed>
          <TableHead ref={theadRef}>
            <tr>
              <Th width={220} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('pvs.table.name', 'Name')}</Th>
              <Th width={120} {...sortHead('status')} sort={sortKey === 'status' && sortDir}>{tr('pvs.table.status', 'Status')}</Th>
              <Th width={180} {...sortHead('storageClass')} sort={sortKey === 'storageClass' && sortDir}>{tr('pvs.table.storageClass', 'StorageClass')}</Th>
              <Th width={110} {...sortHead('capacity')} sort={sortKey === 'capacity' && sortDir}>{tr('pvs.table.capacity', 'Capacity')}</Th>
              <Th width={170} className="col-optional" {...sortHead('accessModes')} sort={sortKey === 'accessModes' && sortDir}>{tr('pvs.table.accessModes', 'Access modes')}</Th>
              <Th width={140} {...sortHead('reclaimPolicy')} sort={sortKey === 'reclaimPolicy' && sortDir}>{tr('pvs.table.reclaimPolicy', 'Reclaim policy')}</Th>
              <Th width={180} {...sortHead('claim')} sort={sortKey === 'claim' && sortDir}>{tr('pvs.table.claim', 'Claim')}</Th>
              <Th width={120} className="col-optional" {...sortHead('volumeMode')} sort={sortKey === 'volumeMode' && sortDir}>{tr('pvs.table.volumeMode', 'Volume mode')}</Th>
              <Th width={190} className="col-optional" {...sortHead('source')} sort={sortKey === 'source' && sortDir}>{tr('pvs.table.source', 'Source')}</Th>
              <Th width={160} className="col-optional" {...sortHead('reason')} sort={sortKey === 'reason' && sortDir}>{tr('pvs.table.reason', 'Reason')}</Th>
              <Th low width={90} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('pvs.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedPVs.map((pv, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={pv.name}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'PersistentVolume',
                  name: pv.name,
                  rawJson: pvToRawJson(pv),
                }))}
              >
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{pv.name}</span></td>
                <td className="py-3 px-4">
                  <Badge tone={statusBadgeTone(pv.status)}>{pv.status || '-'}</Badge>
                </td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{pv.storage_class || '-'}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{pv.capacity || '-'}</td>
                <td className="col-optional py-3 px-4 text-xs"><span className="block truncate">{(pv.access_modes || []).join(', ') || '-'}</span></td>
                <td className="py-3 px-4 text-xs"><span className="block truncate">{pv.reclaim_policy || '-'}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{claimToText(pv.claim_ref)}</span></td>
                <td className="col-optional py-3 px-4 text-xs">{pv.volume_mode || '-'}</td>
                <td className="col-optional py-3 px-4 text-xs"><span className="block truncate">{pv.source || pv.driver || '-'}</span></td>
                <td className="col-optional py-3 px-4 text-xs"><span className="block truncate" title={pv.message || undefined}>{pv.reason || '-'}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(pv.created_at)}</td>
              </tr>
            ))}
            {isLoading && (
              <TableSkeletonRows columns={11} label={tr('common.loading', 'Loading…')} />
            )}

            {sortedPVsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={11} resource="pvs" searching={searching} />
            )}
          </TableBody>
            <TableFillerRows count={rowsPerPage - pagedPVs.length} columnCount={11} />
        </Table>
      </div>

      <ListPager columnsId="storage/pvs" currentPage={currentPage} totalPages={totalPages} total={sortedPVsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
