// GatewayClasses 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/gateway/GatewayClasses.tsx 의 table JSX (sort header +
// tbody + 빈/로딩 상태 + pagination footer) 추출. cluster-scoped 라 namespace
// 컬럼 없음. 5 컬럼 모두 sortable (name/controller/status/parameters/age).
// min-w-[940px].

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { GatewayClassInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import {
  formatAge,
  formatParametersRef,
  gatewayClassToRawJson,
  type SortKey,
} from './gatewayClassHelpers'
import { openOnPress } from '@/components/openOnPress'
import { Card } from '@/components/ui/Card'

interface OpenDetailArgs {
  kind: string
  name: string
  rawJson?: Record<string, unknown>
}

interface Props {
  pagedGatewayClasses: GatewayClassInfo[]
  sortedGatewayClassesLength: number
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

export function GatewayClassTable({
  pagedGatewayClasses,
  sortedGatewayClassesLength,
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
        <Table minWidth={940} fixed>
          <TableHead ref={theadRef}>
            <tr>
              <Th className="w-[220px]" data-col="name" sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')}>
                {tr('gatewayClassesPage.table.name', 'Name')}
              </Th>
              <Th className="w-[270px]" data-col="controller" sort={sortKey === 'controller' && sortDir} onSort={() => handleSort('controller')}>
                {tr('gatewayClassesPage.table.controller', 'Controller')}
              </Th>
              <Th className="w-[170px]" data-col="status" sort={sortKey === 'status' && sortDir} onSort={() => handleSort('status')}>
                {tr('gatewayClassesPage.table.conditions', 'Conditions')}
              </Th>
              <Th className="w-[200px]" data-col="parameters" sort={sortKey === 'parameters' && sortDir} onSort={() => handleSort('parameters')}>
                {tr('gatewayClassesPage.table.parametersRef', 'Parameters ref')}
              </Th>
              <Th low className="w-[90px]" data-col="age" sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')}>
                {tr('gatewayClassesPage.table.age', 'Age')}
              </Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedGatewayClasses.map((item, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={item.name}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'GatewayClass',
                  name: item.name,
                  rawJson: gatewayClassToRawJson(item),
                }))}
              >
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{item.name}</span></td>
                <td className="py-3 px-4 text-xs"><span className="block truncate">{item.controller_name || '-'}</span></td>
                <td className="py-3 px-4 text-xs"><span className="block truncate">{item.status || '-'}</span></td>
                <td className="py-3 px-4 text-xs"><span className="block truncate">{formatParametersRef(item)}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(item.created_at)}</td>
              </tr>
            ))}
            {isLoading && <TableSkeletonRows columns={5} label={tr('common.loading', 'Loading…')} />}

            {sortedGatewayClassesLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={5} resource="gatewayclasses" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedGatewayClasses.length - (isLoading ? 5 : 0)} columnCount={5} />
        </Table>
      </div>

      <ListPager columnsId="gateway/gatewayclasses" currentPage={currentPage} totalPages={totalPages} total={sortedGatewayClassesLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
