// ResourceClaimTemplates 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/gpu/ResourceClaimTemplates.tsx 의 table JSX (sort
// header + tbody + 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable
// 의 ref/rowsPerPage 는 부모에서 hook 호출 후 props 로 전달.
// 4 컬럼 (namespace + name + requests + age) 모두 sortable. min-w-[800px].
// Template 은 status/badge 없음 — ResourceClaimsTable 보다 1 컬럼 적음.

import type { Dispatch, RefObject, SetStateAction } from 'react'
import { ChevronDown, ChevronUp, Loader2 } from 'lucide-react'
import type { ResourceClaimTemplateItem } from '@/services/api'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { formatAge, type SortKey } from './resourceClaimTemplatesHelpers'
import { Trans } from 'react-i18next'
import { openOnPress } from '@/components/openOnPress'
import { SortButton } from '@/components/SortButton'
import { sortHeaderProps } from '@/components/sortHeaderProps'

interface OpenDetailArgs {
  kind: string
  name: string
  namespace: string
}

interface Props {
  pagedResourceClaimTemplates: ResourceClaimTemplateItem[]
  sortedResourceClaimTemplatesLength: number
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

export function ResourceClaimTemplatesTable({
  pagedResourceClaimTemplates,
  sortedResourceClaimTemplatesLength,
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
  const renderSortIcon = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) return null
    return sortDir === 'asc'
      ? <ChevronUp className="w-3.5 h-3.5 text-slate-300" />
      : <ChevronDown className="w-3.5 h-3.5 text-slate-300" />
  }

  return (
    <div ref={tableContainerRef} className="card flex-1 min-h-0 flex flex-col">
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <table className="w-full text-sm min-w-[800px] table-fixed">
          <thead ref={theadRef} className="text-slate-400">
            <tr>
              {showNamespaceColumn && (
                <th className="col-low text-left py-3 px-4 w-[200px] cursor-pointer" {...sortHead('namespace')}>
                  <SortButton>{tr('resourceClaimTemplatesPage.table.namespace', 'Namespace')}{renderSortIcon('namespace')}</SortButton>
                </th>
              )}
              <th className="text-left py-3 px-4 w-[280px] cursor-pointer" {...sortHead('name')}>
                <SortButton>{tr('resourceClaimTemplatesPage.table.name', 'Name')}{renderSortIcon('name')}</SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[120px] cursor-pointer" {...sortHead('requests')}>
                <SortButton>{tr('resourceClaimTemplatesPage.table.requests', 'Requests')}{renderSortIcon('requests')}</SortButton>
              </th>
              <th className="col-low text-left py-3 px-4 w-[100px] cursor-pointer" {...sortHead('age')}>
                <SortButton>{tr('resourceClaimTemplatesPage.table.age', 'Age')}{renderSortIcon('age')}</SortButton>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700">
            {pagedResourceClaimTemplates.map((item, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${item.namespace}/${item.name}`}
                className="text-slate-200 hover:bg-slate-800/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'ResourceClaimTemplate',
                  name: item.name,
                  namespace: item.namespace,
                }))}
              >
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={item.namespace}><span className="block truncate">{item.namespace}</span></td>}
                <td className="py-3 px-4 font-medium text-ink"><span className="block truncate">{item.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{item.request_count || 0}</td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(item.created_at)}</td>
              </tr>
            ))}
            {isLoading && (
              <tr>
                <td colSpan={showNamespaceColumn ? 4 : 3} className="py-10 px-4 text-center text-slate-400">
                  <div className="inline-flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    
                    <Trans i18nKey="common.loading" />
                  </div>
                </td>
              </tr>
            )}

            {sortedResourceClaimTemplatesLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 4 : 3} resource="resourceclaimtemplates" searching={searching} />
            )}
          </tbody>
            <AdaptiveTableFillerRows count={rowsPerPage - pagedResourceClaimTemplates.length} columnCount={3 + (showNamespaceColumn ? 1 : 0)} />
        </table>
      </div>

      <ListPager columnsId="gpu/resourceclaimtemplates" currentPage={currentPage} totalPages={totalPages} total={sortedResourceClaimTemplatesLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </div>
  )
}
