// LimitRanges 테이블 — sort header / tbody / 빈·로딩 / pagination.
//
// LimitRanges.tsx 본체에서 분리. 부모는 데이터 + sort/page 상태 + sort
// handler 만 prop 으로 전달. useAdaptiveTable 의 ref/rowsPerPage 는
// 부모에서 hook 호출 후 props 로 받음.

import type { LimitRangeInfo } from '@/services/api'
import { useTranslation } from 'react-i18next'
import { ListPager } from '@/components/ui/TablePagination'
import {
  getLimitTypes,
  formatAge,
  type SortKey,
} from './limitRangeHelpers'
import { openOnPress } from '@/components/openOnPress'
import { Table, TableBody, TableHead, Th, TableFillerRows, TableSkeletonRows } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { Card } from '@/components/ui/Card'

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

  return (
    <Card ref={containerRef} fill>
      <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table fixed minWidth={700}>
          <TableHead ref={theadRef}>
            <tr>
              <Th width={250} sort={sortKey === 'name' && sortDir} onSort={() => onSort('name')} data-col="name">{tr('limitRanges.table.name', 'Name')}</Th>
              {showNamespaceColumn && (
                <Th low width={150} sort={sortKey === 'namespace' && sortDir} onSort={() => onSort('namespace')} data-col="namespace">{tr('limitRanges.table.namespace', 'Namespace')}</Th>
              )}
              <Th width={200} sort={sortKey === 'types' && sortDir} onSort={() => onSort('types')} data-col="types">{tr('limitRanges.table.types', 'Types')}</Th>
              <Th low width={100} sort={sortKey === 'age' && sortDir} onSort={() => onSort('age')} data-col="age">{tr('limitRanges.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedLimitRanges.map((lr, idx) => (
              <tr
                ref={idx === 0 ? firstRowRef : undefined}
                key={`${lr.namespace}/${lr.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => onOpenDetail(lr))}
              >
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{lr.name}</span></td>
                {showNamespaceColumn && (
                  <td className="col-low py-3 px-4 text-xs font-mono text-fg-neutral-muted" title={lr.namespace}>{lr.namespace}</td>
                )}
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{getLimitTypes(lr)}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(lr.created_at)}</td>
              </tr>
            ))}
            {isLoading && <TableSkeletonRows columns={showNamespaceColumn ? 4 : 3} label={t('common.loading')} />}

            {sortedLimitRangesLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 4 : 3} resource="limitranges" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedLimitRanges.length} columnCount={3 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>
      <ListPager columnsId="cluster/limit-ranges" currentPage={currentPage} totalPages={totalPages} total={sortedLimitRangesLength} rowsPerPage={rowsPerPage} onPageChange={onPageChange} />
    </Card>
  )
}
