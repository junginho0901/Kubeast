import { RefObject } from 'react'
import { Loader2, ChevronDown, ChevronUp } from 'lucide-react'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { formatRelative, getStatusColor } from './namespaceHelpers'
import type { NamespaceInfo, SortKey, SortDir } from './namespaceHelpers'
import { Trans } from 'react-i18next'
import { openOnPress } from '@/components/openOnPress'
import { SortButton } from '@/components/SortButton'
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
  const sortHead = sortHeaderProps(sortKey, sortDir, onSort)
  const renderSortIcon = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) return null
    return sortDir === 'asc' ? (
      <ChevronUp className="w-3.5 h-3.5 text-slate-300" />
    ) : (
      <ChevronDown className="w-3.5 h-3.5 text-slate-300" />
    )
  }

  return (
    <div ref={tableContainerRef} className="card flex-1 min-h-0 flex flex-col">
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <table className="w-full text-sm min-w-[700px] table-fixed">
          <thead ref={theadRef} className="text-slate-400">
            <tr>
              <th className="text-left py-3 px-4 w-[40%] cursor-pointer" {...sortHead('name')}>
                <SortButton>
                  {tr('namespaces.table.name', 'Name')}{renderSortIcon('name')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[15%] cursor-pointer" {...sortHead('status')}>
                <SortButton>
                  {tr('namespaces.table.status', 'Status')}{renderSortIcon('status')}
                </SortButton>
              </th>
              <th className="col-optional text-left py-3 px-4 w-[30%]">
                {tr('namespaces.table.labels', 'Labels')}
              </th>
              <th className="col-low text-left py-3 px-4 w-[15%] cursor-pointer" {...sortHead('age')}>
                <SortButton>
                  {tr('namespaces.table.age', 'Age')}{renderSortIcon('age')}
                </SortButton>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700">
            {pagedNamespaces.map((ns, idx) => {
              // kubernetes.io/metadata.name is set on every namespace and always equals its name
              const labelEntries = ns.labels ? Object.entries(ns.labels).filter(([k]) => k !== 'kubernetes.io/metadata.name') : []
              return (
                <tr
                  ref={idx === 0 ? firstRowRef : undefined}
                  key={ns.name}
                  className="text-slate-200 hover:bg-slate-800/60 cursor-pointer"
                  {...openOnPress(() => onRowClick(ns.name))}
                >
                  <td className="py-3 px-4 font-medium text-ink">
                    <span className="block truncate">{ns.name}</span>
                  </td>
                  <td className="py-3 px-4">
                    <span className={`badge ${getStatusColor(ns.status)}`}>{ns.status}</span>
                  </td>
                  <td className="col-optional py-3 px-4 text-xs">
                    <div className="flex flex-nowrap items-center gap-1 max-w-full overflow-hidden min-w-0 whitespace-nowrap">
                      {labelEntries.length > 0
                        ? labelEntries.slice(0, 2).map(([k, v]) => (
                            <span
                              key={k}
                              className="badge badge-neutral inline-block bg-slate-700/40 px-2 py-0.5 font-normal text-slate-300 truncate max-w-[160px]"
                              title={`${k}=${v}`}
                            >
                              {`${k}=${v}`}
                            </span>
                          ))
                        : <span className="text-slate-500">-</span>}
                      {labelEntries.length > 2 && (
                        <span className="text-slate-500 shrink-0">+{labelEntries.length - 2}</span>
                      )}
                    </div>
                  </td>
                  <td className="col-low py-3 px-4 text-xs font-mono">
                    <span className="block truncate">{formatRelative(ns.created_at)}</span>
                  </td>
                </tr>
              )
            })}
            {isLoadingNs && (
              <tr>
                <td colSpan={4} className="py-10 px-4 text-center text-slate-400">
                  <div className="inline-flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    
                    <Trans i18nKey="common.loading" />
                  </div>
                </td>
              </tr>
            )}

            {sortedNamespacesCount === 0 && !isLoadingNs && (
              <TableEmptyRow colSpan={4} resource="namespaces" searching={!!searchQuery.trim()} />
            )}
          </tbody>
          <AdaptiveTableFillerRows count={rowsPerPage - pagedNamespaces.length} columnCount={4} />
        </table>
      </div>
      <ListPager columnsId="namespaces" currentPage={currentPage} totalPages={totalPages} total={sortedNamespacesCount} rowsPerPage={rowsPerPage} onPageChange={onPageChange} />
    </div>
  )
}
