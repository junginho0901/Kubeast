import { useTranslation } from 'react-i18next'
import { ListPager } from '@/components/ui/TablePagination'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import type { GPUNodeInfo } from '@/services/api'
import { getStatusColor, type SortKey } from './gpuNodesHelpers'
import { nodeStatusParts } from '@/utils/nodeStatus'
import { vendorNames } from '../gpuNumbers'
import { openOnPress } from '@/components/openOnPress'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { Badge } from '@/components/ui/Badge'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { Card } from '@/components/ui/Card'

interface Props {
  sortedNodes: GPUNodeInfo[]
  pagedNodes: GPUNodeInfo[]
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
  showCharts: boolean
}

export default function GPUNodesTable({
  sortedNodes,
  pagedNodes,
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
  showCharts,
}: Props) {
  const { t } = useTranslation()
  const tr = (key: string, fallback: string, options?: Record<string, any>) =>
    t(key, { defaultValue: fallback, ...options })
  const { open: openDetail } = useResourceDetail()

  const sortHead = sortHeaderProps(sortKey, sortDir, onSort)
  return (
    <Card ref={tableContainerRef} fill={!showCharts} className={showCharts ? 'flex min-h-[420px] flex-col' : undefined}>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table minWidth={1090} fixed>
          <TableHead ref={theadRef}>
            <tr>
              <Th width={220} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('gpuNodes.table.name', 'Name')}</Th>
              <Th width={110} {...sortHead('gpu_vendor')} sort={sortKey === 'gpu_vendor' && sortDir}>{tr('gpuNodes.table.vendor', 'Vendor')}</Th>
              <Th width={200} {...sortHead('gpu_model')} sort={sortKey === 'gpu_model' && sortDir}>{tr('gpuNodes.table.gpuModel', 'GPU model')}</Th>
              <Th width={120} {...sortHead('gpu_memory')} sort={sortKey === 'gpu_memory' && sortDir}>{tr('gpuNodes.table.gpuMemory', 'GPU memory')}</Th>
              <Th width={110} {...sortHead('gpu_capacity')} sort={sortKey === 'gpu_capacity' && sortDir}>{tr('gpuNodes.table.capacity', 'Capacity')}</Th>
              <Th width={120} {...sortHead('gpu_allocatable')} sort={sortKey === 'gpu_allocatable' && sortDir}>{tr('gpuNodes.table.allocatable', 'Allocatable')}</Th>
              <Th width={110} {...sortHead('status')} sort={sortKey === 'status' && sortDir}>{tr('gpuNodes.table.status', 'Status')}</Th>
              <Th width={130} className="col-optional" {...sortHead('mig_strategy')} sort={sortKey === 'mig_strategy' && sortDir}>{tr('gpuNodes.table.migStrategy', 'MIG strategy')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedNodes.map((node, idx) => (
              <tr
                ref={idx === 0 ? firstRowRef : undefined}
                key={node.name}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({ kind: 'Node', name: node.name }))}
              >
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{node.name}</span></td>
                <td className="py-3 px-4 text-xs"><span className="block truncate">{vendorNames(node.gpu_vendors) || '-'}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{node.gpu_model ?? '-'}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{node.gpu_memory ?? '-'}</td>
                <td className="py-3 px-4 text-xs font-mono">{node.gpu_capacity}</td>
                <td className="py-3 px-4 text-xs font-mono">{node.gpu_allocatable}</td>
                <td className="py-3 px-4">
                  <div className="flex flex-wrap gap-1">
                    {nodeStatusParts(node.status).map((part) => (
                      <Badge key={part} tone={getStatusColor(part)}>{part}</Badge>
                    ))}
                  </div>
                </td>
                <td className="col-optional py-3 px-4 text-xs font-mono">{node.mig_strategy ?? '-'}</td>
              </tr>
            ))}
            {isLoading && (
              <TableSkeletonRows columns={8} label={tr('common.loading', 'Loading…')} />
            )}
            {sortedNodes.length === 0 && !isLoading && (
              <TableEmptyRow colSpan={8} resource="gpu" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedNodes.length} columnCount={8} />
        </Table>
      </div>
      <ListPager columnsId="gpu/nodes" currentPage={currentPage} totalPages={totalPages} total={sortedNodes.length} rowsPerPage={rowsPerPage} onPageChange={(p) => setCurrentPage(() => p)} />
    </Card>
  )
}
