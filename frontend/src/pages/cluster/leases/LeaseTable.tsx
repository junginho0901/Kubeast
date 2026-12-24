// Leases 테이블 — sort header (5 컬럼) / tbody / pagination.
//
// Leases.tsx 본체에서 분리. holder/duration 컬럼 LimitRanges 와 다름.

import type { LeaseInfo } from '@/services/api'
import { useTranslation } from 'react-i18next'
import { ListPager } from '@/components/ui/TablePagination'
import { formatAge, type SortKey } from './leaseHelpers'
import { openOnPress } from '@/components/openOnPress'
import { Table, TableBody, TableHead, Th, TableFillerRows, TableSkeletonRows } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { Card } from '@/components/ui/Card'

interface LeaseTableProps {
  pagedLeases: LeaseInfo[]
  sortedLeasesLength: number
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
  onOpenDetail: (item: LeaseInfo) => void
  containerRef: React.RefObject<HTMLDivElement | null>
  bodyRef: React.RefObject<HTMLDivElement | null>
  theadRef: React.RefObject<HTMLTableSectionElement | null>
  firstRowRef: React.RefObject<HTMLTableRowElement | null>
}

export function LeaseTable({
  pagedLeases,
  sortedLeasesLength,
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
}: LeaseTableProps) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })

  return (
    <Card ref={containerRef} fill>
      <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table fixed minWidth={700}>
          <TableHead ref={theadRef}>
            <tr>
              {showNamespaceColumn && (
                <Th low width={150} sort={sortKey === 'namespace' && sortDir} onSort={() => onSort('namespace')} data-col="namespace">{tr('leases.table.namespace', 'Namespace')}</Th>
              )}
              <Th width={250} sort={sortKey === 'name' && sortDir} onSort={() => onSort('name')} data-col="name">{tr('leases.table.name', 'Name')}</Th>
              <Th width={200} sort={sortKey === 'holder' && sortDir} onSort={() => onSort('holder')} data-col="holder">{tr('leases.table.holder', 'Holder')}</Th>
              <Th width={120} className="col-optional" sort={sortKey === 'duration' && sortDir} onSort={() => onSort('duration')} data-col="duration">{tr('leases.table.duration', 'Duration (s)')}</Th>
              <Th low width={100} sort={sortKey === 'age' && sortDir} onSort={() => onSort('age')} data-col="age">{tr('leases.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedLeases.map((l, idx) => (
              <tr
                ref={idx === 0 ? firstRowRef : undefined}
                key={`${l.namespace}/${l.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => onOpenDetail(l))}
              >
                {showNamespaceColumn && (
                  <td className="col-low py-3 px-4 text-xs font-mono text-fg-neutral-muted" title={l.namespace}>{l.namespace}</td>
                )}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{l.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{l.holder_identity || '-'}</span></td>
                <td className="col-optional py-3 px-4 text-xs font-mono">{l.lease_duration_seconds ?? '-'}</td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(l.created_at)}</td>
              </tr>
            ))}
            {isLoading && <TableSkeletonRows columns={showNamespaceColumn ? 5 : 4} label={t('common.loading')} />}

            {sortedLeasesLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 5 : 4} resource="leases" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedLeases.length} columnCount={4 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>
      <ListPager columnsId="cluster/leases" currentPage={currentPage} totalPages={totalPages} total={sortedLeasesLength} rowsPerPage={rowsPerPage} onPageChange={onPageChange} />
    </Card>
  )
}
