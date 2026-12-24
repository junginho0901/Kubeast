// VPA 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/workloads/VPAs.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { VPAInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import {
  formatAge,
  vpaCount,
  vpaToRawJson,
  type SortKey,
} from './vpaHelpers'
import { openOnPress } from '@/components/openOnPress'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { Badge } from '@/components/ui/Badge'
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
  pagedVPAs: VPAInfo[]
  sortedVPAsLength: number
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

export function VPATable({
  pagedVPAs,
  sortedVPAsLength,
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
        <Table minWidth={1300} fixed>
          <TableHead ref={theadRef}>
            <tr>
              {showNamespaceColumn && (
                <Th data-col="namespace" low width={150}>{tr('vpas.table.namespace', 'Namespace')}</Th>
              )}
              <Th width={220} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('vpas.table.name', 'Name')}</Th>
              <Th width={200} {...sortHead('target')} sort={sortKey === 'target' && sortDir}>{tr('vpas.table.reference', 'Reference')}</Th>
              <Th width={120} {...sortHead('updateMode')} sort={sortKey === 'updateMode' && sortDir}>{tr('vpas.table.mode', 'Mode')}</Th>
              <Th width={120} {...sortHead('cpu')} sort={sortKey === 'cpu' && sortDir}>{tr('vpas.table.cpu', 'CPU')}</Th>
              <Th width={120} {...sortHead('memory')} sort={sortKey === 'memory' && sortDir}>{tr('vpas.table.memory', 'Memory')}</Th>
              <Th width={130} {...sortHead('provided')} sort={sortKey === 'provided' && sortDir}>{tr('vpas.table.provided', 'Provided')}</Th>
              {/* the CRD's wide columns MinReplicas and OOMSeconds (VPA 1.7) */}
              <Th width={130} className="col-optional" {...sortHead('minReplicas')} sort={sortKey === 'minReplicas' && sortDir}>{tr('vpas.table.minReplicas', 'Min replicas')}</Th>
              <Th width={130} className="col-optional" {...sortHead('oomSeconds')} sort={sortKey === 'oomSeconds' && sortDir}>{tr('vpas.table.oomSeconds', 'OOM seconds')}</Th>
              <Th low width={130} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('vpas.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedVPAs.map((v, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${v.namespace}/${v.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'VerticalPodAutoscaler',
                  name: v.name,
                  namespace: v.namespace,
                  rawJson: vpaToRawJson(v),
                }))}
              >
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={v.namespace}>{v.namespace}</td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{v.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{v.target_ref || '-'}</span></td>
                <td className="py-3 px-4 text-xs">{v.update_mode || '-'}</td>
                <td className="py-3 px-4 text-xs font-mono">{v.cpu_target || '-'}</td>
                <td className="py-3 px-4 text-xs font-mono">{v.memory_target || '-'}</td>
                <td className="py-3 px-4">
                  {v.provided ? (
                    <Badge tone={v.provided === 'True' ? 'positive' : 'warning'}>
                      {v.provided}
                    </Badge>
                  ) : (
                    <span className="text-xs font-mono text-fg-neutral-subtle">-</span>
                  )}
                </td>
                <td className="col-optional py-3 px-4 text-xs font-mono">{vpaCount(v.min_replicas)}</td>
                <td className="col-optional py-3 px-4 text-xs font-mono">{vpaCount(v.evict_after_oom_seconds)}</td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(v.created_at)}</td>
              </tr>
            ))}
            {isLoading && (
              <TableSkeletonRows columns={showNamespaceColumn ? 10 : 9} label={tr('common.loading', 'Loading…')} />
            )}

            {sortedVPAsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 10 : 9} resource="vpas" searching={searching} />
            )}
          </TableBody>
            <TableFillerRows count={rowsPerPage - pagedVPAs.length} columnCount={9 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>
      <ListPager columnsId="workloads/vpas" currentPage={currentPage} totalPages={totalPages} total={sortedVPAsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
