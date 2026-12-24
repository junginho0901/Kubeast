// Services 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/network/Services.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달.
// namespace 컬럼은 sortable 아님 (원본 그대로). 나머지 7 컬럼 sortable.

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { ServiceInfo } from '@/services/api'
import { Badge } from '@/components/ui/Badge'
import { ListPager } from '@/components/ui/TablePagination'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import {
  formatPorts,
  formatSelector,
  formatAge,
  serviceToRawJson,
  type SortKey,
} from './serviceHelpers'
import { openOnPress } from '@/components/openOnPress'
import { Card } from '@/components/ui/Card'

interface OpenDetailArgs {
  kind: string
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
}

interface Props {
  pagedServices: ServiceInfo[]
  sortedServicesLength: number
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

export function ServiceTable({
  pagedServices,
  sortedServicesLength,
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
              {showNamespaceColumn && <Th data-col="namespace" low className="w-[150px]">{tr('servicesPage.table.namespace', 'Namespace')}</Th>}
              <Th className="w-[240px]" data-col="name" sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')}>
                {tr('servicesPage.table.name', 'Name')}
              </Th>
              <Th className="w-[120px]" data-col="type" sort={sortKey === 'type' && sortDir} onSort={() => handleSort('type')}>
                {tr('servicesPage.table.type', 'Type')}
              </Th>
              <Th className="w-[150px]" data-col="clusterIp" sort={sortKey === 'clusterIp' && sortDir} onSort={() => handleSort('clusterIp')}>
                {tr('servicesPage.table.clusterIp', 'Cluster IP')}
              </Th>
              <Th className="w-[150px]" data-col="externalIp" sort={sortKey === 'externalIp' && sortDir} onSort={() => handleSort('externalIp')}>
                {tr('servicesPage.table.externalIp', 'External IP')}
              </Th>
              <Th className="w-[300px]" data-col="ports" sort={sortKey === 'ports' && sortDir} onSort={() => handleSort('ports')}>
                {tr('servicesPage.table.ports', 'Ports')}
              </Th>
              <Th className="col-optional w-[220px]" data-col="selector" sort={sortKey === 'selector' && sortDir} onSort={() => handleSort('selector')}>
                {tr('servicesPage.table.selector', 'Selector')}
              </Th>
              <Th low className="w-[90px]" data-col="age" sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')}>
                {tr('servicesPage.table.age', 'Age')}
              </Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedServices.map((svc, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${svc.namespace}/${svc.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'Service',
                  name: svc.name,
                  namespace: svc.namespace,
                  rawJson: serviceToRawJson(svc),
                }))}
              >
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={svc.namespace}>{svc.namespace}</td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{svc.name}</span></td>
                <td className="py-3 px-4"><Badge tone="informative">{svc.type || '-'}</Badge></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{svc.cluster_ip || '-'}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{svc.external_ip || '-'}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{formatPorts(svc.ports)}</span></td>
                <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate">{formatSelector(svc.selector ?? {})}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(svc.created_at)}</td>
              </tr>
            ))}
            {isLoading && <TableSkeletonRows columns={showNamespaceColumn ? 8 : 7} label={tr('common.loading', 'Loading…')} />}

            {sortedServicesLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 8 : 7} resource="services" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedServices.length - (isLoading ? 5 : 0)} columnCount={7 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>

      <ListPager columnsId="network/services" currentPage={currentPage} totalPages={totalPages} total={sortedServicesLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
