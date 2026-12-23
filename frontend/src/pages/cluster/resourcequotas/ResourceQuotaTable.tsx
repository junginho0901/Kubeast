// ResourceQuotas 테이블 — sort header (4 컬럼) / tbody / pagination.
//
// ResourceQuotas.tsx 본체에서 분리. requests 컬럼 = status_hard key 개수.

import type { ResourceQuotaInfo } from '@/services/api'
import { useTranslation, Trans } from 'react-i18next'
import { ChevronDown, ChevronUp, Loader2 } from 'lucide-react'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { formatAge, type SortKey } from './resourceQuotaHelpers'
import { openOnPress } from '@/components/openOnPress'
import { SortButton } from '@/components/SortButton'
import { sortHeaderProps } from '@/components/sortHeaderProps'

interface ResourceQuotaTableProps {
  pagedResourceQuotas: ResourceQuotaInfo[]
  sortedResourceQuotasLength: number
  isLoading: boolean
  showNamespaceColumn: boolean
  sortKey: SortKey
  sortDir: 'asc' | 'desc'
  onSort: (key: NonNullable<SortKey>) => void
  currentPage: number
  totalPages: number
  rowsPerPage: number
  onPageChange: (page: number) => void
  searching?: boolean
  onOpenDetail: (item: ResourceQuotaInfo) => void
  containerRef: React.RefObject<HTMLDivElement | null>
  bodyRef: React.RefObject<HTMLDivElement | null>
  theadRef: React.RefObject<HTMLTableSectionElement | null>
  firstRowRef: React.RefObject<HTMLTableRowElement | null>
}

export function ResourceQuotaTable({
  pagedResourceQuotas,
  sortedResourceQuotasLength,
  isLoading,
  showNamespaceColumn,
  sortKey,
  sortDir,
  onSort,
  currentPage,
  totalPages,
  rowsPerPage,
  onPageChange,
  searching,
  onOpenDetail,
  containerRef,
  bodyRef,
  theadRef,
  firstRowRef,
}: ResourceQuotaTableProps) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })

  const sortHead = sortHeaderProps(sortKey, sortDir, onSort)
  const renderSortIcon = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) return null
    return sortDir === 'asc'
      ? <ChevronUp className="w-3.5 h-3.5 text-slate-300" />
      : <ChevronDown className="w-3.5 h-3.5 text-slate-300" />
  }

  return (
    <div ref={containerRef} className="card flex-1 min-h-0 flex flex-col">
      <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
        <table className="w-full text-sm min-w-[700px] table-fixed">
          <thead ref={theadRef} className="text-slate-400">
            <tr>
              <th className="text-left py-3 px-4 w-[250px] cursor-pointer" {...sortHead('name')}>
                <SortButton>
                  {tr('resourceQuotas.table.name', 'Name')}{renderSortIcon('name')}
                </SortButton>
              </th>
              {showNamespaceColumn && (
                <th className="col-low text-left py-3 px-4 w-[150px] cursor-pointer" {...sortHead('namespace')}>
                  <SortButton>
                    {tr('resourceQuotas.table.namespace', 'Namespace')}{renderSortIcon('namespace')}
                  </SortButton>
                </th>
              )}
              <th className="text-left py-3 px-4 w-[120px] cursor-pointer" {...sortHead('requests')}>
                <SortButton>
                  {tr('resourceQuotas.table.requests', 'Request')}{renderSortIcon('requests')}
                </SortButton>
              </th>
              <th className="col-low text-left py-3 px-4 w-[100px] cursor-pointer" {...sortHead('age')}>
                <SortButton>
                  {tr('resourceQuotas.table.age', 'Age')}{renderSortIcon('age')}
                </SortButton>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700">
            {pagedResourceQuotas.map((rq, idx) => (
              <tr
                ref={idx === 0 ? firstRowRef : undefined}
                key={`${rq.namespace}/${rq.name}`}
                className="text-slate-200 hover:bg-slate-800/60 cursor-pointer"
                {...openOnPress(() => onOpenDetail(rq))}
              >
                <td className="py-3 px-4 font-medium text-ink"><span className="block truncate">{rq.name}</span></td>
                {showNamespaceColumn && (
                  <td className="col-low py-3 px-4 text-xs font-mono text-slate-400" title={rq.namespace}>{rq.namespace}</td>
                )}
                <td className="py-3 px-4 text-xs font-mono">{Object.keys(rq.status_hard || {}).length}</td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(rq.created_at)}</td>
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

            {sortedResourceQuotasLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 4 : 3} resource="resourcequotas" searching={searching} />
            )}
          </tbody>
          <AdaptiveTableFillerRows count={rowsPerPage - pagedResourceQuotas.length} columnCount={3 + (showNamespaceColumn ? 1 : 0)} />
        </table>
      </div>
      <ListPager columnsId="cluster/resource-quotas" currentPage={currentPage} totalPages={totalPages} total={sortedResourceQuotasLength} rowsPerPage={rowsPerPage} onPageChange={onPageChange} />
    </div>
  )
}
