import { useTranslation, Trans } from 'react-i18next'
import { Loader2, ChevronDown, ChevronUp } from 'lucide-react'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import type { DeviceClassItem } from '@/services/api'
import { deviceClassToRawJson, formatAge, type SortKey } from './deviceClassesHelpers'
import { openOnPress } from '@/components/openOnPress'
import { SortButton } from '@/components/SortButton'
import { sortHeaderProps } from '@/components/sortHeaderProps'

interface Props {
  sortedDeviceClasses: DeviceClassItem[]
  pagedDeviceClasses: DeviceClassItem[]
  isLoading: boolean
  sortKey: SortKey
  sortDir: 'asc' | 'desc'
  onSort: (key: NonNullable<SortKey>) => void
  currentPage: number
  totalPages: number
  rowsPerPage: number
  setCurrentPage: (updater: (prev: number) => number) => void
  searching?: boolean
  tableContainerRef: React.RefObject<HTMLDivElement | null>
  tableBodyRef: React.RefObject<HTMLDivElement | null>
  theadRef: React.RefObject<HTMLTableSectionElement | null>
  firstRowRef: React.RefObject<HTMLTableRowElement | null>
}

export default function DeviceClassesTable({
  sortedDeviceClasses,
  pagedDeviceClasses,
  isLoading,
  sortKey,
  sortDir,
  onSort,
  currentPage,
  totalPages,
  rowsPerPage,
  setCurrentPage,
  searching,
  tableContainerRef,
  tableBodyRef,
  theadRef,
  firstRowRef,
}: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const { open: openDetail } = useResourceDetail()

  const sortHead = sortHeaderProps(sortKey, sortDir, onSort)
  const renderSortIcon = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) return null
    return sortDir === 'asc'
      ? <ChevronUp className="w-3.5 h-3.5 text-slate-300" />
      : <ChevronDown className="w-3.5 h-3.5 text-slate-300" />
  }

  return (
    <div ref={tableContainerRef} className="card flex-1 min-h-0 flex flex-col">
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <table className="w-full text-sm min-w-[940px] table-fixed">
          <thead ref={theadRef} className="text-slate-400">
            <tr>
              <th className="text-left py-3 px-4 w-[280px] cursor-pointer" {...sortHead('name')}>
                <SortButton>{tr('deviceClassesPage.table.name', 'Name')}{renderSortIcon('name')}</SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[150px] cursor-pointer" {...sortHead('selectors')}>
                <SortButton>{tr('deviceClassesPage.table.selectors', 'Selectors')}{renderSortIcon('selectors')}</SortButton>
              </th>
              <th className="col-low text-left py-3 px-4 w-[90px] cursor-pointer" {...sortHead('age')}>
                <SortButton>{tr('deviceClassesPage.table.age', 'Age')}{renderSortIcon('age')}</SortButton>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700">
            {pagedDeviceClasses.map((item, idx) => (
              <tr
                ref={idx === 0 ? firstRowRef : undefined}
                key={item.name}
                className="text-slate-200 hover:bg-slate-800/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'DeviceClass',
                  name: item.name,
                  rawJson: deviceClassToRawJson(item),
                }))}
              >
                <td className="py-3 px-4 font-medium text-ink"><span className="block truncate">{item.name}</span></td>
                <td className="py-3 px-4 text-xs">{item.selector_count ?? 0}</td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(item.created_at)}</td>
              </tr>
            ))}
            {isLoading && (
              <tr>
                <td colSpan={3} className="py-10 px-4 text-center text-slate-400">
                  <div className="inline-flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    
                    <Trans i18nKey="common.loading" />
                  </div>
                </td>
              </tr>
            )}

            {sortedDeviceClasses.length === 0 && !isLoading && (
              <TableEmptyRow colSpan={3} resource="deviceclasses" searching={searching} />
            )}
          </tbody>
          <AdaptiveTableFillerRows count={rowsPerPage - pagedDeviceClasses.length} columnCount={3} />
        </table>
      </div>

      <ListPager columnsId="gpu/device-classes" currentPage={currentPage} totalPages={totalPages} total={sortedDeviceClasses.length} rowsPerPage={rowsPerPage} onPageChange={(p) => setCurrentPage(() => p)} />
    </div>
  )
}
