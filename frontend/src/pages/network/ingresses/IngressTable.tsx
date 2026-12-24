// Ingress 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/network/Ingresses.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { IngressInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import {
  formatAddresses,
  formatAge,
  formatHosts,
  formatRules,
  ingressToRawJson,
  type SortKey,
} from './ingressHelpers'
import { openOnPress } from '@/components/openOnPress'
import { Card } from '@/components/ui/Card'

interface OpenDetailArgs {
  kind: string
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
}

interface Props {
  pagedIngresses: IngressInfo[]
  sortedIngressesLength: number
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

export function IngressTable({
  pagedIngresses,
  sortedIngressesLength,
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
                <Th low className="w-[150px]" data-col="namespace" sort={sortKey === 'namespace' && sortDir} onSort={() => handleSort('namespace')}>
                  {tr('ingressesPage.table.namespace', 'Namespace')}
                </Th>
              )}
              <Th className="w-[220px]" data-col="name" sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')}>
                {tr('ingressesPage.table.name', 'Name')}
              </Th>
              <Th className="w-[130px]" data-col="class" sort={sortKey === 'class' && sortDir} onSort={() => handleSort('class')}>
                {tr('ingressesPage.table.class', 'Class')}
              </Th>
              <Th className="w-[250px]" data-col="hosts" sort={sortKey === 'hosts' && sortDir} onSort={() => handleSort('hosts')}>
                {tr('ingressesPage.table.hosts', 'Hosts')}
              </Th>
              <Th className="w-[250px]" data-col="backends" sort={sortKey === 'backends' && sortDir} onSort={() => handleSort('backends')}>
                {tr('ingressesPage.table.routes', 'Routes')}
              </Th>
              <Th className="w-[190px]" data-col="addresses" sort={sortKey === 'addresses' && sortDir} onSort={() => handleSort('addresses')}>
                {tr('ingressesPage.table.addresses', 'Address')}
              </Th>
              <Th low className="w-[90px]" data-col="age" sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')}>
                {tr('ingressesPage.table.age', 'Age')}
              </Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedIngresses.map((ing, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${ing.namespace}/${ing.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'Ingress',
                  name: ing.name,
                  namespace: ing.namespace,
                  rawJson: ingressToRawJson(ing),
                }))}
              >
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={ing.namespace}>{ing.namespace}</td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{ing.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{ing.class || '-'}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{formatHosts(ing)}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{formatRules(ing)}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{formatAddresses(ing)}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(ing.created_at)}</td>
              </tr>
            ))}
            {isLoading && <TableSkeletonRows columns={showNamespaceColumn ? 7 : 6} label={tr('common.loading', 'Loading…')} />}

            {sortedIngressesLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 7 : 6} resource="ingresses" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedIngresses.length - (isLoading ? 5 : 0)} columnCount={6 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>

      <ListPager columnsId="network/ingresses" currentPage={currentPage} totalPages={totalPages} total={sortedIngressesLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
