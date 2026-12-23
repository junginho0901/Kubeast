// LimitRanges 테이블 — sort header / tbody / 빈·로딩 / pagination.
//
// LimitRanges.tsx 본체에서 분리. 부모는 데이터 + sort/page 상태 + sort
// handler 만 prop 으로 전달. useAdaptiveTable 의 ref/rowsPerPage 는
// 부모에서 hook 호출 후 props 로 받음.

import type { LimitRangeInfo } from '@/services/api'
import { useTranslation, Trans } from 'react-i18next'
import { ChevronDown, ChevronUp, Loader2 } from 'lucide-react'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import {
  getLimitTypes,
  formatAge,
  type SortKey,
} from './limitRangeHelpers'
import { openOnPress } from '@/components/openOnPress'
import { SortButton } from '@/components/SortButton'
import { sortHeaderProps } from '@/components/sortHeaderProps'

interface LimitRangeTableProps {
  pagedLimitRanges: LimitRangeInfo[]
  sortedLimitRangesLength: number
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
  onOpenDetail: (item: LimitRangeInfo) => void
  containerRef: React.RefObject<HTMLDivElement | null>
  bodyRef: React.RefObject<HTMLDivElement | null>
  theadRef: React.RefObject<HTMLTableSectionElement | null>
  firstRowRef: React.RefObject<HTMLTableRowElement | null>
}

export function LimitRangeTable({
  pagedLimitRanges,
  sortedLimitRangesLength,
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
}: LimitRangeTableProps) {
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
                  {tr('limitRanges.table.name', 'Name')}{renderSortIcon('name')}
                </SortButton>
              </th>
              {showNamespaceColumn && (
                <th className="col-low text-left py-3 px-4 w-[150px] cursor-pointer" {...sortHead('namespace')}>
                  <SortButton>
                    {tr('limitRanges.table.namespace', 'Namespace')}{renderSortIcon('namespace')}
                  </SortButton>
                </th>
              )}
              <th className="text-left py-3 px-4 w-[200px] cursor-pointer" {...sortHead('types')}>
                <SortButton>
                  {tr('limitRanges.table.types', 'Types')}{renderSortIcon('types')}
                </SortButton>
              </th>
              <th className="col-low text-left py-3 px-4 w-[100px] cursor-pointer" {...sortHead('age')}>
                <SortButton>
                  {tr('limitRanges.table.age', 'Age')}{renderSortIcon('age')}
                </SortButton>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700">
            {pagedLimitRanges.map((lr, idx) => (
              <tr
                ref={idx === 0 ? firstRowRef : undefined}
                key={`${lr.namespace}/${lr.name}`}
                className="text-slate-200 hover:bg-slate-800/60 cursor-pointer"
                {...openOnPress(() => onOpenDetail(lr))}
              >
                <td className="py-3 px-4 font-medium text-ink"><span className="block truncate">{lr.name}</span></td>
                {showNamespaceColumn && (
                  <td className="col-low py-3 px-4 text-xs font-mono text-slate-400" title={lr.namespace}>{lr.namespace}</td>
                )}
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{getLimitTypes(lr)}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(lr.created_at)}</td>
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

            {sortedLimitRangesLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 4 : 3} resource="limitranges" searching={searching} />
            )}
          </tbody>
          <AdaptiveTableFillerRows count={rowsPerPage - pagedLimitRanges.length} columnCount={3 + (showNamespaceColumn ? 1 : 0)} />
        </table>
      </div>
      <ListPager columnsId="cluster/limit-ranges" currentPage={currentPage} totalPages={totalPages} total={sortedLimitRangesLength} rowsPerPage={rowsPerPage} onPageChange={onPageChange} />
    </div>
  )
}
