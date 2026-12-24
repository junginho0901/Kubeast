// EndpointSlice 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/network/EndpointSlices.tsx 의 table JSX (sort header +
// tbody + 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의
// ref/rowsPerPage 는 부모에서 hook 호출 후 props 로 전달.
// Endpoints preview 컬럼만 정렬 X (다른 9 컬럼은 sortable).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { EndpointSliceInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import {
  endpointSliceToRawJson,
  formatAge,
  formatEndpointPreview,
  formatPorts,
  resolveNotReadyCount,
  type SortKey,
} from './endpointSliceHelpers'
import { openOnPress } from '@/components/openOnPress'
import { Card } from '@/components/ui/Card'

interface OpenDetailArgs {
  kind: string
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
}

interface Props {
  pagedEndpointSlices: EndpointSliceInfo[]
  sortedEndpointSlicesLength: number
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

export function EndpointSliceTable({
  pagedEndpointSlices,
  sortedEndpointSlicesLength,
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
        <Table minWidth={1320} fixed>
          <TableHead ref={theadRef}>
            <tr>
              {showNamespaceColumn && (
                <Th low className="w-[160px]" data-col="namespace" sort={sortKey === 'namespace' && sortDir} onSort={() => handleSort('namespace')}>
                  {tr('endpointSlicesPage.table.namespace', 'Namespace')}
                </Th>
              )}
              <Th className="w-[220px]" data-col="name" sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')}>
                {tr('endpointSlicesPage.table.name', 'Name')}
              </Th>
              <Th className="w-[180px]" data-col="service" sort={sortKey === 'service' && sortDir} onSort={() => handleSort('service')}>
                {tr('endpointSlicesPage.table.service', 'Service')}
              </Th>
              <Th className="col-optional w-[120px]" data-col="addressType" sort={sortKey === 'addressType' && sortDir} onSort={() => handleSort('addressType')}>
                {tr('endpointSlicesPage.table.addressType', 'Address type')}
              </Th>
              <Th className="col-optional w-[260px]" data-col="ports" sort={sortKey === 'ports' && sortDir} onSort={() => handleSort('ports')}>
                {tr('endpointSlicesPage.table.ports', 'Ports')}
              </Th>
              <Th className="w-[280px]">
                {tr('endpointSlicesPage.table.endpoints', 'Endpoints')}
              </Th>
              <Th className="w-[90px]" data-col="endpoints" sort={sortKey === 'endpoints' && sortDir} onSort={() => handleSort('endpoints')}>
                {tr('endpointSlicesPage.table.total', 'Total')}
              </Th>
              <Th className="w-[90px]" data-col="ready" sort={sortKey === 'ready' && sortDir} onSort={() => handleSort('ready')}>
                {tr('endpointSlicesPage.table.ready', 'Ready')}
              </Th>
              <Th className="w-[110px]" data-col="notReady" sort={sortKey === 'notReady' && sortDir} onSort={() => handleSort('notReady')}>
                {tr('endpointSlicesPage.table.notReady', 'Not ready')}
              </Th>
              <Th low className="w-[90px]" data-col="age" sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')}>
                {tr('endpointSlicesPage.table.age', 'Age')}
              </Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedEndpointSlices.map((es, idx) => {
              const notReady = resolveNotReadyCount(es)
              return (
                <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                  key={`${es.namespace}/${es.name}`}
                  className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                  {...openOnPress(() => openDetail({
                    kind: 'EndpointSlice',
                    name: es.name,
                    namespace: es.namespace,
                    rawJson: endpointSliceToRawJson(es),
                  }))}
                >
                  {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={es.namespace}>{es.namespace}</td>}
                  <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{es.name}</span></td>
                  <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{es.service_name || '-'}</span></td>
                  <td className="col-optional py-3 px-4 text-xs font-mono">{es.address_type || '-'}</td>
                  <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate">{formatPorts(es.ports)}</span></td>
                  <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{formatEndpointPreview(es)}</span></td>
                  <td className="py-3 px-4 text-xs font-mono">{es.endpoints_total || 0}</td>
                  <td className="py-3 px-4 text-xs font-mono">{es.endpoints_ready || 0}</td>
                  <td className="py-3 px-4 text-xs font-mono">{notReady}</td>
                  <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(es.created_at)}</td>
                </tr>
              )
            })}
            {isLoading && <TableSkeletonRows columns={showNamespaceColumn ? 10 : 9} label={tr('common.loading', 'Loading…')} />}

            {sortedEndpointSlicesLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 10 : 9} resource="endpointslices" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedEndpointSlices.length - (isLoading ? 5 : 0)} columnCount={9 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>

      <ListPager columnsId="network/endpointslices" currentPage={currentPage} totalPages={totalPages} total={sortedEndpointSlicesLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
