// PDB 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/workloads/PDBs.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { PDBInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import {
  formatAge,
  pdbToRawJson,
  type SortKey,
} from './pdbHelpers'
import { openOnPress } from '@/components/openOnPress'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { Card } from '@/components/ui/Card'

interface OpenDetailArgs {
  kind: string
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
}

interface Props {
  pagedPDBs: PDBInfo[]
  sortedPDBsLength: number
  isLoading: boolean
  showNamespaceColumn: boolean
  sortKey: SortKey
  setSortKey: Dispatch<SetStateAction<SortKey>>
  sortDir: 'asc' | 'desc'
  setSortDir: Dispatch<SetStateAction<'asc' | 'desc'>>
  currentPage: number
  setCurrentPage: Dispatch<SetStateAction<number>>
  searching?: boolean
  totalPages: number
  rowsPerPage: number
  tableContainerRef: RefObject<HTMLDivElement | null>
  tableBodyRef: RefObject<HTMLDivElement | null>
  theadRef: RefObject<HTMLTableSectionElement | null>
  firstRowRef: RefObject<HTMLTableRowElement | null>
  openDetail: (args: OpenDetailArgs) => void
  tr: (key: string, fallback: string, options?: Record<string, any>) => string
}

export function PDBTable({
  pagedPDBs,
  sortedPDBsLength,
  isLoading,
  showNamespaceColumn,
  sortKey,
  setSortKey,
  sortDir,
  setSortDir,
  currentPage,
  setCurrentPage,
  searching,
  totalPages,
  rowsPerPage,
  tableContainerRef,
  tableBodyRef,
  theadRef,
  firstRowRef,
  openDetail,
  tr,
}: Props) {
  const handleSort = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) {
      setSortKey(key)
      setSortDir('asc')
      return
    }
    if (sortDir === 'asc') {
      setSortDir('desc')
      return
    }
    setSortKey(null)
  }

  const sortHead = sortHeaderProps(sortKey, sortDir, handleSort)
  return (
    <Card ref={tableContainerRef} fill>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table minWidth={900} fixed>
          <TableHead ref={theadRef}>
            <tr>
              {showNamespaceColumn && (
                <Th data-col="namespace" low width={140}>{tr('pdbs.table.namespace', 'Namespace')}</Th>
              )}
              <Th width={200} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('pdbs.table.name', 'Name')}</Th>
              <Th width={120} {...sortHead('minAvailable')} sort={sortKey === 'minAvailable' && sortDir}>{tr('pdbs.table.minAvailable', 'Min available')}</Th>
              <Th width={130} {...sortHead('maxUnavailable')} sort={sortKey === 'maxUnavailable' && sortDir}>{tr('pdbs.table.maxUnavailable', 'Max unavailable')}</Th>
              <Th width={140} {...sortHead('allowedDisruptions')} sort={sortKey === 'allowedDisruptions' && sortDir}>{tr('pdbs.table.allowedDisruptions', 'Allowed disruptions')}</Th>
              <Th width={110} {...sortHead('currentHealthy')} sort={sortKey === 'currentHealthy' && sortDir}>{tr('pdbs.table.currentHealthy', 'Current')}</Th>
              <Th width={100} {...sortHead('desiredHealthy')} sort={sortKey === 'desiredHealthy' && sortDir}>{tr('pdbs.table.desiredHealthy', 'Desired')}</Th>
              <Th low width={100} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('pdbs.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedPDBs.map((p, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${p.namespace}/${p.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'PodDisruptionBudget',
                  name: p.name,
                  namespace: p.namespace,
                  rawJson: pdbToRawJson(p),
                }))}
              >
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={p.namespace}>{p.namespace}</td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{p.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{p.min_available ?? '-'}</td>
                <td className="py-3 px-4 text-xs font-mono">{p.max_unavailable ?? '-'}</td>
                <td className="py-3 px-4 text-xs font-mono">{p.disruptions_allowed}</td>
                <td className="py-3 px-4 text-xs font-mono">{p.current_healthy}/{p.desired_healthy}</td>
                <td className="py-3 px-4 text-xs font-mono">{p.desired_healthy}</td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(p.created_at)}</td>
              </tr>
            ))}
            {isLoading && (
              <TableSkeletonRows columns={showNamespaceColumn ? 8 : 7} label={tr('common.loading', 'Loading…')} />
            )}

            {sortedPDBsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 8 : 7} resource="pdbs" searching={searching} />
            )}
          </TableBody>
            <TableFillerRows count={rowsPerPage - pagedPDBs.length} columnCount={7 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>
      <ListPager columnsId="workloads/pdbs" currentPage={currentPage} totalPages={totalPages} total={sortedPDBsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
