// ReferenceGrants 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/gateway/ReferenceGrants.tsx 의 table JSX (sort header +
// tbody + 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/
// rowsPerPage 는 부모에서 hook 호출 후 props 로 전달.
// 5 컬럼 (namespace + name + from + to + age) 모두 sortable. min-w-[800px]
// (다른 Gateway 페이지보다 좁음 — 5 컬럼이라 작음).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { ReferenceGrantInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import {
  formatAge,
  formatFrom,
  formatTo,
  referenceGrantToRawJson,
  type SortKey,
} from './referenceGrantHelpers'
import { openOnPress } from '@/components/openOnPress'
import { Card } from '@/components/ui/Card'

interface OpenDetailArgs {
  kind: string
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
}

interface Props {
  pagedReferenceGrants: ReferenceGrantInfo[]
  sortedReferenceGrantsLength: number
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

export function ReferenceGrantTable({
  pagedReferenceGrants,
  sortedReferenceGrantsLength,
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

  return (
    <Card ref={tableContainerRef} fill>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table minWidth={800} fixed>
          <TableHead ref={theadRef}>
            <tr>
              {showNamespaceColumn && (
                <Th low className="w-[170px]" data-col="namespace" sort={sortKey === 'namespace' && sortDir} onSort={() => handleSort('namespace')}>
                  {tr('referenceGrantsPage.table.namespace', 'Namespace')}
                </Th>
              )}
              <Th className="w-[220px]" data-col="name" sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')}>
                {tr('referenceGrantsPage.table.name', 'Name')}
              </Th>
              <Th className="w-[280px]" data-col="from" sort={sortKey === 'from' && sortDir} onSort={() => handleSort('from')}>
                {tr('referenceGrantsPage.table.from', 'From')}
              </Th>
              <Th className="w-[280px]" data-col="to" sort={sortKey === 'to' && sortDir} onSort={() => handleSort('to')}>
                {tr('referenceGrantsPage.table.to', 'To')}
              </Th>
              <Th low className="w-[90px]" data-col="age" sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')}>
                {tr('referenceGrantsPage.table.age', 'Age')}
              </Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedReferenceGrants.map((item, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${item.namespace}/${item.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'ReferenceGrant',
                  name: item.name,
                  namespace: item.namespace,
                  rawJson: referenceGrantToRawJson(item),
                }))}
              >
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={item.namespace}><span className="block truncate">{item.namespace}</span></td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{item.name}</span></td>
                <td className="py-3 px-4 text-xs"><span className="block truncate">{formatFrom(item)}</span></td>
                <td className="py-3 px-4 text-xs"><span className="block truncate">{formatTo(item)}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(item.created_at)}</td>
              </tr>
            ))}
            {isLoading && <TableSkeletonRows columns={showNamespaceColumn ? 5 : 4} label={tr('common.loading', 'Loading…')} />}

            {sortedReferenceGrantsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 5 : 4} resource="referencegrants" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedReferenceGrants.length - (isLoading ? 5 : 0)} columnCount={4 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>

      <ListPager columnsId="gateway/referencegrants" currentPage={currentPage} totalPages={totalPages} total={sortedReferenceGrantsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
