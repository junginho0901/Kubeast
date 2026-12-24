// HPA 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/workloads/HPAs.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { HPAInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import {
  formatAge,
  hasCurrentMetric,
  hpaToRawJson,
  type SortKey,
} from './hpaHelpers'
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
  pagedHPAs: HPAInfo[]
  sortedHPAsLength: number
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

export function HPATable({
  pagedHPAs,
  sortedHPAsLength,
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
        <Table minWidth={1040} fixed>
          <TableHead ref={theadRef}>
            <tr>
              {showNamespaceColumn && (
                <Th data-col="namespace" low width={150}>{tr('hpas.table.namespace', 'Namespace')}</Th>
              )}
              <Th width={250} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('hpas.table.name', 'Name')}</Th>
              <Th width={240} {...sortHead('target')} sort={sortKey === 'target' && sortDir}>{tr('hpas.table.reference', 'Reference')}</Th>
              <Th width={120} {...sortHead('minReplicas')} sort={sortKey === 'minReplicas' && sortDir}>{tr('hpas.table.min', 'Min')}</Th>
              <Th width={120} {...sortHead('maxReplicas')} sort={sortKey === 'maxReplicas' && sortDir}>{tr('hpas.table.max', 'Max')}</Th>
              <Th width={150} {...sortHead('currentReplicas')} sort={sortKey === 'currentReplicas' && sortDir}>{tr('hpas.table.replicas', 'Replicas')}</Th>
              <Th low width={160} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('hpas.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedHPAs.map((h, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${h.namespace}/${h.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'HorizontalPodAutoscaler',
                  name: h.name,
                  namespace: h.namespace,
                  rawJson: hpaToRawJson(h),
                }))}
              >
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={h.namespace}>{h.namespace}</td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{h.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{h.target_ref || '-'}</span></td>
                <td className="py-3 px-4 text-xs font-mono">{h.min_replicas ?? '-'}</td>
                <td className="py-3 px-4 text-xs font-mono">{h.max_replicas}</td>
                <td className="py-3 px-4 text-xs font-mono">{h.current_replicas ?? 0}/{hasCurrentMetric(h) ? (h.desired_replicas ?? 0) : '-'}</td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(h.created_at)}</td>
              </tr>
            ))}
            {isLoading && (
              <TableSkeletonRows columns={showNamespaceColumn ? 7 : 6} label={tr('common.loading', 'Loading…')} />
            )}

            {sortedHPAsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 7 : 6} resource="hpas" searching={searching} />
            )}
          </TableBody>
            <TableFillerRows count={rowsPerPage - pagedHPAs.length} columnCount={6 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>
      <ListPager columnsId="workloads/hpas" currentPage={currentPage} totalPages={totalPages} total={sortedHPAsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
