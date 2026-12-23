// Job 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/workloads/Jobs.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import { ChevronDown, ChevronUp, Loader2 } from 'lucide-react'
import type { JobInfo } from '@/services/api'
import { AdaptiveTableFillerRows } from '@/components/AdaptiveTableFillerRows'
import { ListPager } from '@/components/ListPager'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import {
  formatAge,
  formatDuration,
  getJobStatusColor,
  jobCompletionsCell,
  jobDurationSeconds,
  jobToWorkloadRawJson,
  type SortKey,
} from './jobHelpers'
import { Trans } from 'react-i18next'
import { openOnPress } from '@/components/openOnPress'
import { BulkCell, BulkHeadCell, type BulkColumn } from '@/components/bulk/BulkCheck'
import { SortButton } from '@/components/SortButton'
import { sortHeaderProps } from '@/components/sortHeaderProps'

interface OpenDetailArgs {
  kind: string
  name: string
  namespace: string
  rawJson?: Record<string, unknown>
}

interface Props {
  pagedJobs: JobInfo[]
  sortedJobsLength: number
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
  /** the check column of a bulk choice; none for a person who may do no bulk action */
  bulk?: BulkColumn<JobInfo> | null
}

export function JobTable({
  pagedJobs,
  sortedJobsLength,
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
  bulk,
}: Props) {
  const columns = (showNamespaceColumn ? 8 : 7) + (bulk ? 1 : 0)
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
        <table className="w-full text-sm min-w-[1260px] table-fixed">
          <thead ref={theadRef} className="text-slate-400">
            <tr>
              {bulk && <BulkHeadCell column={bulk} />}
              {showNamespaceColumn && <th data-col="namespace" className="col-low text-left py-3 px-4 w-[140px]">{tr('jobs.table.namespace', 'Namespace')}</th>}
              <th className="text-left py-3 px-4 w-[220px] cursor-pointer" {...sortHead('name')}>
                <SortButton>{tr('jobs.table.name', 'Name')}{renderSortIcon('name')}</SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[130px] cursor-pointer" {...sortHead('completions')}>
                <SortButton>{tr('jobs.table.completions', 'Completions')}{renderSortIcon('completions')}</SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[130px] cursor-pointer" {...sortHead('status')}>
                <SortButton>{tr('jobs.table.status', 'Status')}{renderSortIcon('status')}</SortButton>
              </th>
              <th className="text-left py-3 px-4 w-[120px] cursor-pointer" {...sortHead('duration')}>
                <SortButton>{tr('jobs.table.duration', 'Duration')}{renderSortIcon('duration')}</SortButton>
              </th>
              <th className="col-optional text-left py-3 px-4 w-[220px] cursor-pointer" {...sortHead('containers')}>
                <SortButton>{tr('jobs.table.containers', 'Containers')}{renderSortIcon('containers')}</SortButton>
              </th>
              <th className="col-optional text-left py-3 px-4 w-[240px] cursor-pointer" {...sortHead('images')}>
                <SortButton>{tr('jobs.table.images', 'Images')}{renderSortIcon('images')}</SortButton>
              </th>
              <th className="col-low text-left py-3 px-4 w-[90px] cursor-pointer" {...sortHead('age')}>
                <SortButton>{tr('jobs.table.age', 'Age')}{renderSortIcon('age')}</SortButton>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700">
            {pagedJobs.map((job, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${job.namespace}/${job.name}`}
                className="text-slate-200 hover:bg-slate-800/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'Job',
                  name: job.name,
                  namespace: job.namespace,
                  rawJson: jobToWorkloadRawJson(job),
                }))}
              >
                {bulk && <BulkCell column={bulk} row={job} />}
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={job.namespace}>{job.namespace}</td>}
                <td className="py-3 px-4 font-medium text-ink"><span className="block truncate">{job.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono">
                  {jobCompletionsCell(job)}
                </td>
                <td className="py-3 px-4">
                  <span className={`badge ${getJobStatusColor(job.status)}`}>{job.status || '-'}</span>
                </td>
                <td className="py-3 px-4 text-xs font-mono">{formatDuration(jobDurationSeconds(job))}</td>
                <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate">{(job.containers || []).join(', ') || '-'}</span></td>
                <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate">{(job.images || []).join(', ') || '-'}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(job.created_at)}</td>
              </tr>
            ))}
            {isLoading && (
              <tr>
                <td colSpan={columns} className="py-10 px-4 text-center text-slate-400">
                  <div className="inline-flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    
                    <Trans i18nKey="common.loading" />
                  </div>
                </td>
              </tr>
            )}

            {sortedJobsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={columns} resource="jobs" searching={searching} />
            )}
          </tbody>
            <AdaptiveTableFillerRows count={rowsPerPage - pagedJobs.length} columnCount={columns} />
        </table>
      </div>

      <ListPager columnsId="workloads/jobs" currentPage={currentPage} totalPages={totalPages} total={sortedJobsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </div>
  )
}
