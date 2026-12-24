import { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Table, TableHead, TableBody, Th, TableFillerRows, TableSkeletonRows } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'
import { ListPager } from '@/components/ui/TablePagination'
import { formatRelative, getStatusTone } from './namespaceHelpers'
import type { NamespaceInfo, SortKey, SortDir } from './namespaceHelpers'
import { openOnPress } from '@/components/openOnPress'
import { sortHeaderProps } from '@/components/sortHeaderProps'

interface Props {
  pagedNamespaces: NamespaceInfo[]
  sortedNamespacesCount: number
  isLoadingNs: boolean
  searchQuery: string
  sortKey: SortKey
  sortDir: SortDir
  onSort: (key: NonNullable<SortKey>) => void
  currentPage: number
  totalPages: number
  rowsPerPage: number
  onPageChange: (page: number) => void
  tableContainerRef: RefObject<HTMLDivElement | null>
  tableBodyRef: RefObject<HTMLDivElement | null>
  theadRef: RefObject<HTMLTableSectionElement | null>
  firstRowRef: RefObject<HTMLTableRowElement | null>
  onRowClick: (name: string) => void
  tr: (key: string, fallback: string, options?: Record<string, any>) => string
}

export default function NamespaceTable({
  pagedNamespaces,
  sortedNamespacesCount,
  isLoadingNs,
  searchQuery,
  sortKey,
  sortDir,
  onSort,
  currentPage,
  totalPages,
  rowsPerPage,
  onPageChange,
  tableContainerRef,
  tableBodyRef,
  theadRef,
  firstRowRef,
  onRowClick,
  tr,
}: Props) {
  const { t } = useTranslation()
  const sortHead = sortHeaderProps(sortKey, sortDir, onSort)

  return (
    <Card ref={tableContainerRef} fill>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table fixed minWidth={700}>
          <TableHead ref={theadRef}>
            <tr>
              <Th width="40%" {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('namespaces.table.name', 'Name')}</Th>
              <Th width="15%" {...sortHead('status')} sort={sortKey === 'status' && sortDir}>{tr('namespaces.table.status', 'Status')}</Th>
              <Th width="30%" className="col-optional">
                {tr('namespaces.table.labels', 'Labels')}
              </Th>
              <Th low width="15%" {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('namespaces.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedNamespaces.map((ns, idx) => {
              // kubernetes.io/metadata.name is set on every namespace and always equals its name
              const labelEntries = ns.labels ? Object.entries(ns.labels).filter(([k]) => k !== 'kubernetes.io/metadata.name') : []
              return (
                <tr
                  ref={idx === 0 ? firstRowRef : undefined}
                  key={ns.name}
                  className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                  {...openOnPress(() => onRowClick(ns.name))}
                >
                  <td className="py-3 px-4 font-medium text-fg-neutral">
                    <span className="block truncate">{ns.name}</span>
                  </td>
                  <td className="py-3 px-4">
                    <Badge tone={getStatusTone(ns.status)}>{ns.status}</Badge>
                  </td>
                  <td className="col-optional py-3 px-4 text-xs">
                    <div className="flex flex-nowrap items-center gap-1 max-w-full overflow-hidden min-w-0 whitespace-nowrap">
                      {labelEntries.length > 0
                        ? labelEntries.slice(0, 2).map(([k, v]) => (
                            <Badge key={k} truncate className="shrink-0" title={`${k}=${v}`}>
                              {`${k}=${v}`}
                            </Badge>
                          ))
                        : <span className="text-fg-neutral-subtle">-</span>}
                      {labelEntries.length > 2 && (
                        <span className="text-fg-neutral-subtle shrink-0">+{labelEntries.length - 2}</span>
                      )}
                    </div>
                  </td>
                  <td className="col-low py-3 px-4 text-xs font-mono">
                    <span className="block truncate">{formatRelative(ns.created_at)}</span>
                  </td>
                </tr>
              )
            })}
            {isLoadingNs && <TableSkeletonRows columns={4} label={t('common.loading')} />}

            {sortedNamespacesCount === 0 && !isLoadingNs && (
              <TableEmptyRow colSpan={4} resource="namespaces" searching={!!searchQuery.trim()} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedNamespaces.length} columnCount={4} />
        </Table>
      </div>
      <ListPager columnsId="namespaces" currentPage={currentPage} totalPages={totalPages} total={sortedNamespacesCount} rowsPerPage={rowsPerPage} onPageChange={onPageChange} />
    </Card>
  )
}
