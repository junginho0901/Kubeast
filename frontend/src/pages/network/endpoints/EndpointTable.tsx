// Endpoints 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/network/Endpoints.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달.
// 7 컬럼 모두 sortable (namespace sortable 포함).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { EndpointInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import {
  endpointToRawJson,
  formatAddresses,
  formatAge,
  formatPorts,
  type SortKey,
} from './endpointHelpers'
import { openOnPress } from '@/components/openOnPress'
import { Card } from '@/components/ui/Card'

interface OpenDetailArgs {
  kind: string
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
}

interface Props {
  pagedEndpoints: EndpointInfo[]
  sortedEndpointsLength: number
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

export function EndpointTable({
  pagedEndpoints,
  sortedEndpointsLength,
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
        <Table minWidth={1220} fixed>
          <TableHead ref={theadRef}>
            <tr>
              {showNamespaceColumn && (
                <Th low className="w-[160px]" data-col="namespace" sort={sortKey === 'namespace' && sortDir} onSort={() => handleSort('namespace')}>
                  {tr('endpointsPage.table.namespace', 'Namespace')}
                </Th>
              )}
              <Th className="w-[220px]" data-col="name" sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')}>
                {tr('endpointsPage.table.name', 'Name')}
              </Th>
              <Th className="w-[320px]" data-col="addresses" sort={sortKey === 'addresses' && sortDir} onSort={() => handleSort('addresses')}>
                {tr('endpointsPage.table.addresses', 'Addresses')}
              </Th>
              <Th className="col-optional w-[220px]" data-col="ports" sort={sortKey === 'ports' && sortDir} onSort={() => handleSort('ports')}>
                {tr('endpointsPage.table.ports', 'Ports')}
              </Th>
              <Th className="w-[90px]" data-col="ready" sort={sortKey === 'ready' && sortDir} onSort={() => handleSort('ready')}>
                {tr('endpointsPage.table.ready', 'Ready')}
              </Th>
              <Th className="w-[110px]" data-col="notReady" sort={sortKey === 'notReady' && sortDir} onSort={() => handleSort('notReady')}>
                {tr('endpointsPage.table.notReady', 'Not ready')}
              </Th>
              <Th low className="w-[90px]" data-col="age" sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')}>
                {tr('endpointsPage.table.age', 'Age')}
              </Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedEndpoints.map((ep, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${ep.namespace}/${ep.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'Endpoints',
                  name: ep.name,
                  namespace: ep.namespace,
                  rawJson: endpointToRawJson(ep),
                }))}
              >
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={ep.namespace}>{ep.namespace}</td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{ep.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{formatAddresses(ep)}</span></td>
                <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate">{formatPorts(ep.ports)}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{ep.ready_count || 0}</td>
                <td className="py-3 px-4 text-xs font-mono">{ep.not_ready_count || 0}</td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(ep.created_at)}</td>
              </tr>
            ))}
            {isLoading && <TableSkeletonRows columns={showNamespaceColumn ? 7 : 6} label={tr('common.loading', 'Loading…')} />}

            {sortedEndpointsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 7 : 6} resource="endpoints" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedEndpoints.length - (isLoading ? 5 : 0)} columnCount={6 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>

      <ListPager columnsId="network/endpoints" currentPage={currentPage} totalPages={totalPages} total={sortedEndpointsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
