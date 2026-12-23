// VPA 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/workloads/VPAs.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import { ChevronDown, ChevronUp, Loader2 } from 'lucide-react'
import type { VPAInfo } from '@/services/api'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import {
  formatAge,
  vpaCount,
  vpaToRawJson,
  type SortKey,
} from './vpaHelpers'
import { Trans } from 'react-i18next'
import { openOnPress } from '@/components/openOnPress'
import { SortButton } from '@/components/SortButton'
import { sortHeaderProps } from '@/components/sortHeaderProps'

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
  const renderSortIcon = (key: NonNullable<SortKey>) => {
    if (sortKey !== key) return null
    return sortDir === 'asc'
      ? <ChevronUp className="w-3.5 h-3.5 text-slate-300" />
      : <ChevronDown className="w-3.5 h-3.5 text-slate-300" />
  }

  return (
    <div ref={tableContainerRef} className="card flex-1 min-h-0 flex flex-col">
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <table className="w-full text-sm min-w-[1300px] table-fixed">
          <thead ref={theadRef} className="text-slate-400">
            <tr>
              {showNamespaceColumn && (
                <th data-col="namespace" className="col-low text-left py-3 px-4 w-[150px]">{tr('vpas.table.namespace', 'Namespace')}</th>
              )}
              <th className="text-left py-3 px-4 w-[220px] cursor-pointer" {...sortHead('name')}>
                <SortButton>
                  {tr('vpas.table.name', 'Name')}{renderSortIcon('name')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[200px] cursor-pointer" {...sortHead('target')}>
                <SortButton>
                  {tr('vpas.table.reference', 'Reference')}{renderSortIcon('target')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[120px] cursor-pointer" {...sortHead('updateMode')}>
                <SortButton>
                  {tr('vpas.table.mode', 'Mode')}{renderSortIcon('updateMode')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[120px] cursor-pointer" {...sortHead('cpu')}>
                <SortButton>
                  {tr('vpas.table.cpu', 'CPU')}{renderSortIcon('cpu')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[120px] cursor-pointer" {...sortHead('memory')}>
                <SortButton>
                  {tr('vpas.table.memory', 'Memory')}{renderSortIcon('memory')}
                </SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[130px] cursor-pointer" {...sortHead('provided')}>
                <SortButton>
                  {tr('vpas.table.provided', 'Provided')}{renderSortIcon('provided')}
                </SortButton>
              </th>
              {/* the CRD's wide columns MinReplicas and OOMSeconds (VPA 1.7) */}
              <th className="col-optional text-left py-3 px-4 w-[130px] cursor-pointer" {...sortHead('minReplicas')}>
                <SortButton>
                  {tr('vpas.table.minReplicas', 'Min replicas')}{renderSortIcon('minReplicas')}
                </SortButton>
              </th>
              <th className="col-optional text-left py-3 px-4 w-[130px] cursor-pointer" {...sortHead('oomSeconds')}>
                <SortButton>
                  {tr('vpas.table.oomSeconds', 'OOM seconds')}{renderSortIcon('oomSeconds')}
                </SortButton>
              </th>
              <th className="col-low text-left py-3 px-4 w-[130px] cursor-pointer" {...sortHead('age')}>
                <SortButton>
                  {tr('vpas.table.age', 'Age')}{renderSortIcon('age')}
                </SortButton>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700">
            {pagedVPAs.map((v, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${v.namespace}/${v.name}`}
                className="text-slate-200 hover:bg-slate-800/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'VerticalPodAutoscaler',
                  name: v.name,
                  namespace: v.namespace,
                  rawJson: vpaToRawJson(v),
                }))}
              >
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={v.namespace}>{v.namespace}</td>}
                <td className="py-3 px-4 font-medium text-ink"><span className="block truncate">{v.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{v.target_ref || '-'}</span></td>
                <td className="py-3 px-4 text-xs">{v.update_mode || '-'}</td>
                <td className="py-3 px-4 text-xs font-mono">{v.cpu_target || '-'}</td>
                <td className="py-3 px-4 text-xs font-mono">{v.memory_target || '-'}</td>
                <td className="py-3 px-4">
                  {v.provided ? (
                    <span className={`badge ${v.provided === 'True' ? 'badge-success' : 'badge-warning'}`}>
                      {v.provided}
                    </span>
                  ) : (
                    <span className="text-xs font-mono text-slate-500">-</span>
                  )}
                </td>
                <td className="col-optional py-3 px-4 text-xs font-mono">{vpaCount(v.min_replicas)}</td>
                <td className="col-optional py-3 px-4 text-xs font-mono">{vpaCount(v.evict_after_oom_seconds)}</td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(v.created_at)}</td>
              </tr>
            ))}
            {isLoading && (
              <tr>
                <td colSpan={showNamespaceColumn ? 10 : 9} className="py-10 px-4 text-center text-slate-400">
                  <div className="inline-flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    
                    <Trans i18nKey="common.loading" />
                  </div>
                </td>
              </tr>
            )}

            {sortedVPAsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 10 : 9} resource="vpas" searching={searching} />
            )}
          </tbody>
            <AdaptiveTableFillerRows count={rowsPerPage - pagedVPAs.length} columnCount={9 + (showNamespaceColumn ? 1 : 0)} />
        </table>
      </div>
      <ListPager columnsId="workloads/vpas" currentPage={currentPage} totalPages={totalPages} total={sortedVPAsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </div>
  )
}
