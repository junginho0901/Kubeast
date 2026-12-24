import { useTranslation } from 'react-i18next'
import { ListPager } from '@/components/ui/TablePagination'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import type { DeviceClassItem } from '@/services/api'
import { deviceClassToRawJson, formatAge, type SortKey } from './deviceClassesHelpers'
import { openOnPress } from '@/components/openOnPress'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { Card } from '@/components/ui/Card'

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
  return (
    <Card ref={tableContainerRef} fill>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table minWidth={940} fixed>
          <TableHead ref={theadRef}>
            <tr>
              <Th width={280} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('deviceClassesPage.table.name', 'Name')}</Th>
              <Th width={150} {...sortHead('selectors')} sort={sortKey === 'selectors' && sortDir}>{tr('deviceClassesPage.table.selectors', 'Selectors')}</Th>
              <Th low width={90} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('deviceClassesPage.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedDeviceClasses.map((item, idx) => (
              <tr
                ref={idx === 0 ? firstRowRef : undefined}
                key={item.name}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'DeviceClass',
                  name: item.name,
                  rawJson: deviceClassToRawJson(item),
                }))}
              >
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{item.name}</span></td>
                <td className="py-3 px-4 text-xs">{item.selector_count ?? 0}</td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(item.created_at)}</td>
              </tr>
            ))}
            {isLoading && (
              <TableSkeletonRows columns={3} label={tr('common.loading', 'Loading…')} />
            )}

            {sortedDeviceClasses.length === 0 && !isLoading && (
              <TableEmptyRow colSpan={3} resource="deviceclasses" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedDeviceClasses.length} columnCount={3} />
        </Table>
      </div>

      <ListPager columnsId="gpu/device-classes" currentPage={currentPage} totalPages={totalPages} total={sortedDeviceClasses.length} rowsPerPage={rowsPerPage} onPageChange={(p) => setCurrentPage(() => p)} />
    </Card>
  )
}
