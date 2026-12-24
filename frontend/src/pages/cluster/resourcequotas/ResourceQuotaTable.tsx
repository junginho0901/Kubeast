// ResourceQuotas 테이블 — sort header (4 컬럼) / tbody / pagination.
//
// ResourceQuotas.tsx 본체에서 분리. requests 컬럼 = status_hard key 개수.

import type { ResourceQuotaInfo } from '@/services/api'
import { useTranslation } from 'react-i18next'
import { ListPager } from '@/components/ui/TablePagination'
import { formatAge, type SortKey } from './resourceQuotaHelpers'
import { openOnPress } from '@/components/openOnPress'
import { Table, TableBody, TableHead, Th, TableFillerRows, TableSkeletonRows } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { Card } from '@/components/ui/Card'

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

  return (
    <Card ref={containerRef} fill>
      <div ref={bodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table fixed minWidth={700}>
          <TableHead ref={theadRef}>
            <tr>
              <Th width={250} sort={sortKey === 'name' && sortDir} onSort={() => onSort('name')} data-col="name">{tr('resourceQuotas.table.name', 'Name')}</Th>
              {showNamespaceColumn && (
                <Th low width={150} sort={sortKey === 'namespace' && sortDir} onSort={() => onSort('namespace')} data-col="namespace">{tr('resourceQuotas.table.namespace', 'Namespace')}</Th>
              )}
              <Th width={120} sort={sortKey === 'requests' && sortDir} onSort={() => onSort('requests')} data-col="requests">{tr('resourceQuotas.table.requests', 'Resources')}</Th>
              <Th low width={100} sort={sortKey === 'age' && sortDir} onSort={() => onSort('age')} data-col="age">{tr('resourceQuotas.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedResourceQuotas.map((rq, idx) => (
              <tr
                ref={idx === 0 ? firstRowRef : undefined}
                key={`${rq.namespace}/${rq.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => onOpenDetail(rq))}
              >
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{rq.name}</span></td>
                {showNamespaceColumn && (
                  <td className="col-low py-3 px-4 text-xs font-mono text-fg-neutral-muted" title={rq.namespace}>{rq.namespace}</td>
                )}
                <td className="py-3 px-4 text-xs font-mono">{Object.keys(rq.status_hard || {}).length}</td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(rq.created_at)}</td>
              </tr>
            ))}
            {isLoading && <TableSkeletonRows columns={showNamespaceColumn ? 4 : 3} label={t('common.loading')} />}

            {sortedResourceQuotasLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 4 : 3} resource="resourcequotas" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedResourceQuotas.length} columnCount={3 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>
      <ListPager columnsId="cluster/resource-quotas" currentPage={currentPage} totalPages={totalPages} total={sortedResourceQuotasLength} rowsPerPage={rowsPerPage} onPageChange={onPageChange} />
    </Card>
  )
}
