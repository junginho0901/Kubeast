// Gateways 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/gateway/Gateways.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달.
// 8 컬럼 (namespace + name + class + status/Conditions + listeners + routes +
// addresses + age) 모두 sortable. min-w-[1120px].

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { GatewayInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import {
  formatAge,
  gatewayToRawJson,
  type SortKey,
} from './gatewayHelpers'
import { openOnPress } from '@/components/openOnPress'
import { Card } from '@/components/ui/Card'

interface OpenDetailArgs {
  kind: string
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
}

interface Props {
  pagedGateways: GatewayInfo[]
  sortedGatewaysLength: number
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

export function GatewayTable({
  pagedGateways,
  sortedGatewaysLength,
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
        <Table minWidth={1120} fixed>
          <TableHead ref={theadRef}>
            <tr>
              {showNamespaceColumn && (
                <Th low className="w-[170px]" data-col="namespace" sort={sortKey === 'namespace' && sortDir} onSort={() => handleSort('namespace')}>
                  {tr('gatewaysPage.table.namespace', 'Namespace')}
                </Th>
              )}
              <Th className="w-[250px]" data-col="name" sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')}>
                {tr('gatewaysPage.table.name', 'Name')}
              </Th>
              <Th className="w-[170px]" data-col="class" sort={sortKey === 'class' && sortDir} onSort={() => handleSort('class')}>
                {tr('gatewaysPage.table.class', 'Class name')}
              </Th>
              <Th className="w-[160px]" data-col="status" sort={sortKey === 'status' && sortDir} onSort={() => handleSort('status')}>
                {tr('gatewaysPage.table.status', 'Conditions')}
              </Th>
              <Th className="w-[120px]" data-col="listeners" sort={sortKey === 'listeners' && sortDir} onSort={() => handleSort('listeners')}>
                {tr('gatewaysPage.table.listeners', 'Listeners')}
              </Th>
              <Th className="w-[140px]" data-col="routes" sort={sortKey === 'routes' && sortDir} onSort={() => handleSort('routes')}>
                {tr('gatewaysPage.table.attachedRoutes', 'Attached routes')}
              </Th>
              <Th className="col-optional w-[120px]" data-col="addresses" sort={sortKey === 'addresses' && sortDir} onSort={() => handleSort('addresses')}>
                {tr('gatewaysPage.table.addresses', 'Addresses')}
              </Th>
              <Th low className="w-[90px]" data-col="age" sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')}>
                {tr('gatewaysPage.table.age', 'Age')}
              </Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedGateways.map((gateway, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${gateway.namespace}/${gateway.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'Gateway',
                  name: gateway.name,
                  namespace: gateway.namespace,
                  rawJson: gatewayToRawJson(gateway),
                }))}
              >
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={gateway.namespace}><span className="block truncate">{gateway.namespace}</span></td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{gateway.name}</span></td>
                <td className="py-3 px-4 text-xs"><span className="block truncate">{gateway.gateway_class_name || '-'}</span></td>
                <td className="py-3 px-4 text-xs"><span className="block truncate">{gateway.status || '-'}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{gateway.listeners_count || 0}</td>
                <td className="py-3 px-4 text-xs font-mono">{gateway.attached_routes || 0}</td>
                <td className="col-optional py-3 px-4 text-xs font-mono">{gateway.addresses_count || 0}</td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(gateway.created_at)}</td>
              </tr>
            ))}
            {isLoading && <TableSkeletonRows columns={showNamespaceColumn ? 8 : 7} label={tr('common.loading', 'Loading…')} />}

            {sortedGatewaysLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 8 : 7} resource="gateways" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedGateways.length - (isLoading ? 5 : 0)} columnCount={7 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>

      <ListPager columnsId="gateway/gateways" currentPage={currentPage} totalPages={totalPages} total={sortedGatewaysLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
