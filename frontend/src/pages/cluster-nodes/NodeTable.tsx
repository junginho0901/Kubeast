import { RefObject } from 'react'
import { ListPager } from '@/components/ui/TablePagination'
import { formatAge, nodeTone } from './clusterNodeHelpers'
import type { NodeInfo, NodeMetric, SortKey, SortDir } from './clusterNodeHelpers'
import { openOnPress } from '@/components/openOnPress'
import { Table, TableBody, TableHead, Th, TableFillerRows, TableSkeletonRows } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { Badge } from '@/components/ui/Badge'
import { Card } from '@/components/ui/Card'

interface Props {
  pagedNodes: NodeInfo[]
  sortedNodesCount: number
  metricsMap: Map<string, NodeMetric>
  isLoadingNodes: boolean
  sortKey: SortKey
  sortDir: SortDir
  onSort: (key: NonNullable<SortKey>) => void
  currentPage: number
  totalPages: number
  rowsPerPage: number
  onPageChange: (page: number) => void
  searching?: boolean
  tableContainerRef: RefObject<HTMLDivElement | null>
  tableBodyRef: RefObject<HTMLDivElement | null>
  theadRef: RefObject<HTMLTableSectionElement | null>
  firstRowRef: RefObject<HTMLTableRowElement | null>
  onRowClick: (name: string) => void
  tr: (key: string, fallback: string, options?: Record<string, any>) => string
}

export default function NodeTable({
  pagedNodes,
  sortedNodesCount,
  metricsMap,
  isLoadingNodes,
  sortKey,
  sortDir,
  onSort,
  currentPage,
  totalPages,
  rowsPerPage,
  onPageChange,
  searching,
  tableContainerRef,
  tableBodyRef,
  theadRef,
  firstRowRef,
  onRowClick,
  tr,
}: Props) {
  return (
    <Card ref={tableContainerRef} fill>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table fixed minWidth={980}>
          <TableHead ref={theadRef}>
            <tr>
              <Th width={240} sort={sortKey === 'name' && sortDir} onSort={() => onSort('name')} data-col="name">{tr('nodes.table.name', 'Name')}</Th>
              <Th width={120} sort={sortKey === 'status' && sortDir} onSort={() => onSort('status')} data-col="status">{tr('nodes.table.status', 'Status')}</Th>
              <Th width={150} sort={sortKey === 'roles' && sortDir} onSort={() => onSort('roles')} data-col="roles">{tr('nodes.table.roles', 'Roles')}</Th>
              <Th width={130} sort={sortKey === 'cpu' && sortDir} onSort={() => onSort('cpu')} data-col="cpu">{tr('nodes.table.cpu', 'CPU')}</Th>
              <Th width={140} sort={sortKey === 'memory' && sortDir} onSort={() => onSort('memory')} data-col="memory">{tr('nodes.table.memory', 'Memory')}</Th>
              <Th width={130} sort={sortKey === 'version' && sortDir} onSort={() => onSort('version')} data-col="version">{tr('nodes.table.version', 'Version')}</Th>
              <Th width={140} sort={sortKey === 'internal_ip' && sortDir} onSort={() => onSort('internal_ip')} data-col="internal_ip">{tr('nodes.table.internalIp', 'Internal IP')}</Th>
              <Th low width={150} sort={sortKey === 'external_ip' && sortDir} onSort={() => onSort('external_ip')} data-col="external_ip">{tr('nodes.table.externalIp', 'External IP')}</Th>
              <Th low width={110} sort={sortKey === 'age' && sortDir} onSort={() => onSort('age')} data-col="age">{tr('nodes.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedNodes.map((node, idx) => {
              const metric = metricsMap.get(node.name)
              return (
                <tr
                  ref={idx === 0 ? firstRowRef : undefined}
                  key={node.name}
                  className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                  {...openOnPress(() => onRowClick(node.name))}
                >
                  <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{node.name}</span></td>
                  <td className="py-3 px-4">
                    <div className="flex flex-wrap gap-1">
                      {node.status.split(',').map((s: string, i: number) => (
                        <Badge key={i} tone={nodeTone(s.trim())}>{s.trim()}</Badge>
                      ))}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{node.roles && node.roles.length > 0 ? node.roles.join(', ') : '-'}</span></td>
                  <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{metric ? `${metric.cpu} (${metric.cpu_percent ?? '-'})` : '-'}</span></td>
                  <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{metric ? `${metric.memory} (${metric.memory_percent ?? '-'})` : '-'}</span></td>
                  <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{node.version || '-'}</span></td>
                  <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{node.internal_ip || '-'}</span></td>
                  <td className="col-low py-3 px-4 text-xs font-mono"><span className="block truncate">{node.external_ip || '-'}</span></td>
                  <td className="col-low py-3 px-4 text-xs font-mono"><span className="block truncate">{formatAge(node.created_at)}</span></td>
                </tr>
              )
            })}
            {isLoadingNodes && <TableSkeletonRows columns={9} label={tr('common.loading', 'Loading…')} />}

            {sortedNodesCount === 0 && !isLoadingNodes && (
              <TableEmptyRow colSpan={9} resource="nodes" searching={searching} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedNodes.length} columnCount={9} />
        </Table>
      </div>
      <ListPager columnsId="cluster/nodes" currentPage={currentPage} totalPages={totalPages} total={sortedNodesCount} rowsPerPage={rowsPerPage} onPageChange={onPageChange} />
    </Card>
  )
}
