// ResourceClaims 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/gpu/ResourceClaims.tsx 의 table JSX (sort header +
// tbody + 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의
// ref/rowsPerPage 는 부모에서 hook 호출 후 props 로 전달.
// 5 컬럼 (namespace + name + status + requests + age) 모두 sortable.
// min-w-[800px]. status badge: Allocated=emerald / Reserved=cyan /
// Pending=amber (custom inline span — common badge 가 아닌 4-tone gradient).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { ResourceClaimItem } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import { formatAge, stateWords, type SortKey } from './resourceClaimsHelpers'
import { openOnPress } from '@/components/openOnPress'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { Badge } from '@/components/ui/Badge'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { Card } from '@/components/ui/Card'

interface OpenDetailArgs {
  kind: string
  name: string
  namespace: string
}

interface Props {
  pagedResourceClaims: ResourceClaimItem[]
  sortedResourceClaimsLength: number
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

// kubectl's STATE as it prints it: allocated (in use or not) green, pending amber, being deleted neutral
function renderStateBadge(state?: string) {
  const words = stateWords(state)
  if (words.length === 0) return '-'
  const cls = words.includes('deleted')
    ? 'neutral'
    : words.includes('allocated')
      ? 'positive'
      : 'warning'
  return <Badge tone={cls}>{state}</Badge>
}

export function ResourceClaimsTable({
  pagedResourceClaims,
  sortedResourceClaimsLength,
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

  const sortHead = sortHeaderProps(sortKey, sortDir, handleSort)
  return (
    <Card ref={tableContainerRef} fill>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table minWidth={800} fixed>
          <TableHead ref={theadRef}>
            <tr>
              {showNamespaceColumn && (
                <Th low width={200} {...sortHead('namespace')} sort={sortKey === 'namespace' && sortDir}>{tr('resourceClaimsPage.table.namespace', 'Namespace')}</Th>
              )}
              <Th width={280} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('resourceClaimsPage.table.name', 'Name')}</Th>
              <Th width={160} {...sortHead('state')} sort={sortKey === 'state' && sortDir}>{tr('resourceClaimsPage.table.state', 'State')}</Th>
              <Th width={120} {...sortHead('requests')} sort={sortKey === 'requests' && sortDir}>{tr('resourceClaimsPage.table.requests', 'Requests')}</Th>
              <Th low width={100} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('resourceClaimsPage.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedResourceClaims.map((item, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${item.namespace}/${item.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'ResourceClaim',
                  name: item.name,
                  namespace: item.namespace,
                }))}
              >
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={item.namespace}><span className="block truncate">{item.namespace}</span></td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{item.name}</span></td>
                <td className="py-3 px-4 text-xs">{renderStateBadge(item.state)}</td>
                <td className="py-3 px-4 text-xs font-mono">{item.request_count || 0}</td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(item.created_at)}</td>
              </tr>
            ))}
            {isLoading && (
              <TableSkeletonRows columns={showNamespaceColumn ? 5 : 4} label={tr('common.loading', 'Loading…')} />
            )}

            {sortedResourceClaimsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 5 : 4} resource="resourceclaims" searching={searching} />
            )}
          </TableBody>
            <TableFillerRows count={rowsPerPage - pagedResourceClaims.length} columnCount={4 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>

      <ListPager columnsId="gpu/resourceclaims" currentPage={currentPage} totalPages={totalPages} total={sortedResourceClaimsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
