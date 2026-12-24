// StorageClasses 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/storage/StorageClasses.tsx 의 table JSX (sort header +
// tbody + 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/
// rowsPerPage 는 부모에서 hook 호출 후 props 로 전달.
// cluster-scoped 라 namespace 컬럼 없음. 7 sortable 컬럼 (name/provisioner/
// default/reclaimPolicy/bindingMode/allowExpansion/age) + parameters 컬럼
// (Object.keys count 만, sortable 아님 — 원본 보존). min-w-[1300px].
// Default·AllowVolumeExpansion 컬럼은 Yes/No 글자.

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { StorageClassInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import {
  formatAge,
  storageClassToRawJson,
  type SortKey,
} from './storageClassHelpers'
import { openOnPress } from '@/components/openOnPress'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { Card } from '@/components/ui/Card'

interface OpenDetailArgs {
  kind: string
  name: string
  rawJson?: Record<string, unknown>
}

interface Props {
  pagedStorageClasses: StorageClassInfo[]
  sortedStorageClassesLength: number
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

export function StorageClassTable({
  pagedStorageClasses,
  sortedStorageClassesLength,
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
        <Table minWidth={1300} fixed>
          <TableHead ref={theadRef}>
            <tr>
              <Th width={220} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('storageclasses.table.name', 'Name')}</Th>
              <Th width={260} {...sortHead('provisioner')} sort={sortKey === 'provisioner' && sortDir}>{tr('storageclasses.table.provisioner', 'Provisioner')}</Th>
              <Th width={100} {...sortHead('default')} sort={sortKey === 'default' && sortDir}>{tr('storageclasses.table.default', 'Default')}</Th>
              <Th width={160} {...sortHead('reclaimPolicy')} sort={sortKey === 'reclaimPolicy' && sortDir}>{tr('storageclasses.table.reclaimPolicy', 'Reclaim policy')}</Th>
              <Th width={190} {...sortHead('bindingMode')} sort={sortKey === 'bindingMode' && sortDir}>{tr('storageclasses.table.volumeBindingMode', 'Volume binding mode')}</Th>
              <Th width={170} className="col-optional" {...sortHead('allowExpansion')} sort={sortKey === 'allowExpansion' && sortDir}>{tr('storageclasses.table.allowVolumeExpansion', 'Allow volume expansion')}</Th>
              <Th width={120} className="col-optional">{tr('storageclasses.table.parameters', 'Parameters')}</Th>
              <Th low width={90} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('storageclasses.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedStorageClasses.map((sc, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={sc.name}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'StorageClass',
                  name: sc.name,
                  rawJson: storageClassToRawJson(sc),
                }))}
              >
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{sc.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{sc.provisioner || '-'}</span></td>
                <td className="py-3 px-4 text-xs">{sc.is_default ? tr('common.yes', 'Yes') : tr('common.no', 'No')}</td>
                <td className="py-3 px-4 text-xs"><span className="block truncate">{sc.reclaim_policy || '-'}</span></td>
                <td className="py-3 px-4 text-xs"><span className="block truncate">{sc.volume_binding_mode || '-'}</span></td>
                <td className="col-optional py-3 px-4 text-xs">{sc.allow_volume_expansion ? tr('common.yes', 'Yes') : tr('common.no', 'No')}</td>
                <td className="col-optional py-3 px-4 text-xs">{Object.keys(sc.parameters || {}).length}</td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(sc.created_at)}</td>
              </tr>
            ))}
            {isLoading && (
              <TableSkeletonRows columns={8} label={tr('common.loading', 'Loading…')} />
            )}

            {sortedStorageClassesLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={8} resource="storageclasses" searching={searching} />
            )}
          </TableBody>
            <TableFillerRows count={rowsPerPage - pagedStorageClasses.length} columnCount={8} />
        </Table>
      </div>

      <ListPager columnsId="storage/storageclasses" currentPage={currentPage} totalPages={totalPages} total={sortedStorageClassesLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
