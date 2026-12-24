// GRPCRoutes 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/gateway/GRPCRoutes.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달.
// 8 컬럼 (namespace + name + hostnames + parents + rules + backends + status + age)
// 모두 sortable. min-w-[1120px]. HTTPRoutes 와 동일 layout.

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { GRPCRouteInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import {
  formatAge,
  formatHostnames,
  grpcRouteToRawJson,
  type SortKey,
} from './grpcRouteHelpers'
import { openOnPress } from '@/components/openOnPress'
import { Card } from '@/components/ui/Card'

interface OpenDetailArgs {
  kind: string
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
}

interface Props {
  pagedGRPCRoutes: GRPCRouteInfo[]
  sortedGRPCRoutesLength: number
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

export function GRPCRouteTable({
  pagedGRPCRoutes,
  sortedGRPCRoutesLength,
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
                  {tr('grpcRoutesPage.table.namespace', 'Namespace')}
                </Th>
              )}
              <Th className="w-[230px]" data-col="name" sort={sortKey === 'name' && sortDir} onSort={() => handleSort('name')}>
                {tr('grpcRoutesPage.table.name', 'Name')}
              </Th>
              <Th className="w-[260px]" data-col="hostnames" sort={sortKey === 'hostnames' && sortDir} onSort={() => handleSort('hostnames')}>
                {tr('grpcRoutesPage.table.hostnames', 'Hostnames')}
              </Th>
              <Th className="w-[130px]" data-col="parents" sort={sortKey === 'parents' && sortDir} onSort={() => handleSort('parents')}>
                {tr('grpcRoutesPage.table.parentRefs', 'Parent refs')}
              </Th>
              <Th className="w-[110px]" data-col="rules" sort={sortKey === 'rules' && sortDir} onSort={() => handleSort('rules')}>
                {tr('grpcRoutesPage.table.rules', 'Rules')}
              </Th>
              <Th className="w-[130px]" data-col="backends" sort={sortKey === 'backends' && sortDir} onSort={() => handleSort('backends')}>
                {tr('grpcRoutesPage.table.backendRefs', 'Backend refs')}
              </Th>
              <Th className="w-[150px]" data-col="status" sort={sortKey === 'status' && sortDir} onSort={() => handleSort('status')}>
                {tr('grpcRoutesPage.table.status', 'Status')}
              </Th>
              <Th low className="w-[90px]" data-col="age" sort={sortKey === 'age' && sortDir} onSort={() => handleSort('age')}>
                {tr('grpcRoutesPage.table.age', 'Age')}
              </Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedGRPCRoutes.map((item, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${item.namespace}/${item.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'GRPCRoute',
                  name: item.name,
                  namespace: item.namespace,
                  rawJson: grpcRouteToRawJson(item),
                }))}
              >
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={item.namespace}><span className="block truncate">{item.namespace}</span></td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{item.name}</span></td>
                <td className="py-3 px-4 text-xs"><span className="block truncate">{formatHostnames(item)}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{item.parent_refs_count || 0}</td>
                <td className="py-3 px-4 text-xs font-mono">{item.rule_count || 0}</td>
                <td className="py-3 px-4 text-xs font-mono">{item.backend_refs_count || 0}</td>
                <td className="py-3 px-4 text-xs"><span className="block truncate">{item.status || '-'}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(item.created_at)}</td>
              </tr>
            ))}
            {isLoading && <TableSkeletonRows columns={showNamespaceColumn ? 8 : 7} label={tr('common.loading', 'Loading…')} />}

            {sortedGRPCRoutesLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 8 : 7} resource="grpcroutes" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedGRPCRoutes.length - (isLoading ? 5 : 0)} columnCount={7 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>

      <ListPager columnsId="gateway/grpcroutes" currentPage={currentPage} totalPages={totalPages} total={sortedGRPCRoutesLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
