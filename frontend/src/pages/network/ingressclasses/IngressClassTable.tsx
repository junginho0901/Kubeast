// IngressClasses 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/network/IngressClasses.tsx 의 table JSX (sort header +
// tbody + 빈/로딩 상태 + pagination footer) 추출. cluster-scoped 라 namespace
// 컬럼 없음. 5 컬럼 모두 sortable (name/controller/default/parameters/age).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { IngressClassInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import {
  formatAge,
  formatParameters,
  ingressClassToRawJson,
  type SortKey,
} from './ingressClassHelpers'
import { openOnPress } from '@/components/openOnPress'
import { Card } from '@/components/ui/Card'

interface OpenDetailArgs {
  kind: string
  name: string
  rawJson?: Record<string, unknown>
}

interface Props {
  pagedIngressClasses: IngressClassInfo[]
  sortedIngressClassesLength: number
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

export function IngressClassTable({
  pagedIngressClasses,
  sortedIngressClassesLength,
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

  return (
    <Card ref={tableContainerRef} fill>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table minWidth={1060} fixed>
          <TableHead ref={theadRef}>
            <tr>
              <Th className="w-[220px]" data-col="name" sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')}>
                {tr('ingressClassesPage.table.name', 'Name')}
              </Th>
              <Th className="w-[260px]" data-col="controller" sort={sortKey === 'controller' && sortDir} onSort={() => handleSort('controller')}>
                {tr('ingressClassesPage.table.controller', 'Controller')}
              </Th>
              <Th className="w-[110px]" data-col="default" sort={sortKey === 'default' && sortDir} onSort={() => handleSort('default')}>
                {tr('ingressClassesPage.table.default', 'Default')}
              </Th>
              <Th className="w-[310px]" data-col="parameters" sort={sortKey === 'parameters' && sortDir} onSort={() => handleSort('parameters')}>
                {tr('ingressClassesPage.table.parameters', 'Parameters')}
              </Th>
              <Th low className="w-[90px]" data-col="age" sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')}>
                {tr('ingressClassesPage.table.age', 'Age')}
              </Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedIngressClasses.map((item, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={item.name}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'IngressClass',
                  name: item.name,
                  rawJson: ingressClassToRawJson(item),
                }))}
              >
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{item.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{item.controller || '-'}</span></td>
                <td className="py-3 px-4 text-xs">{item.is_default ? tr('common.yes', 'Yes') : tr('common.no', 'No')}</td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{formatParameters(item)}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(item.created_at)}</td>
              </tr>
            ))}
            {isLoading && <TableSkeletonRows columns={5} label={tr('common.loading', 'Loading…')} />}

            {sortedIngressClassesLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={5} resource="ingressclasses" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedIngressClasses.length - (isLoading ? 5 : 0)} columnCount={5} />
        </Table>
      </div>

      <ListPager columnsId="network/ingressclasses" currentPage={currentPage} totalPages={totalPages} total={sortedIngressClassesLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
