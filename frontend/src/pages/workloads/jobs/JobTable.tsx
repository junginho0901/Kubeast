// Job 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/workloads/Jobs.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { JobInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import {
  formatAge,
  formatDuration,
  getJobStatusColor,
  jobCompletionsCell,
  jobDurationSeconds,
  jobToWorkloadRawJson,
  type SortKey,
} from './jobHelpers'
import { openOnPress } from '@/components/openOnPress'
import { BulkCell, BulkHeadCell, type BulkColumn } from '@/components/bulk/BulkCheck'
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
  return (
    <Card ref={tableContainerRef} fill>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table minWidth={1260} fixed>
          <TableHead ref={theadRef}>
            <tr>
              {bulk && <BulkHeadCell column={bulk} />}
              {showNamespaceColumn && <Th data-col="namespace" low width={140}>{tr('jobs.table.namespace', 'Namespace')}</Th>}
              <Th width={220} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('jobs.table.name', 'Name')}</Th>
              <Th width={130} {...sortHead('completions')} sort={sortKey === 'completions' && sortDir}>{tr('jobs.table.completions', 'Completions')}</Th>
              <Th width={130} {...sortHead('status')} sort={sortKey === 'status' && sortDir}>{tr('jobs.table.status', 'Status')}</Th>
              <Th width={120} {...sortHead('duration')} sort={sortKey === 'duration' && sortDir}>{tr('jobs.table.duration', 'Duration')}</Th>
              <Th width={220} className="col-optional" {...sortHead('containers')} sort={sortKey === 'containers' && sortDir}>{tr('jobs.table.containers', 'Containers')}</Th>
              <Th width={240} className="col-optional" {...sortHead('images')} sort={sortKey === 'images' && sortDir}>{tr('jobs.table.images', 'Images')}</Th>
              <Th low width={90} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('jobs.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedJobs.map((job, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${job.namespace}/${job.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'Job',
                  name: job.name,
                  namespace: job.namespace,
                  rawJson: jobToWorkloadRawJson(job),
                }))}
              >
                {bulk && <BulkCell column={bulk} row={job} />}
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={job.namespace}>{job.namespace}</td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{job.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono">
                  {jobCompletionsCell(job)}
                </td>
                <td className="py-3 px-4">
                  <Badge tone={getJobStatusColor(job.status)}>{job.status || '-'}</Badge>
                </td>
                <td className="py-3 px-4 text-xs font-mono">{formatDuration(jobDurationSeconds(job))}</td>
                <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate">{(job.containers || []).join(', ') || '-'}</span></td>
                <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate">{(job.images || []).join(', ') || '-'}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(job.created_at)}</td>
              </tr>
            ))}
            {isLoading && (
              <TableSkeletonRows columns={columns} label={tr('common.loading', 'Loading…')} />
            )}

            {sortedJobsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={columns} resource="jobs" searching={searching} />
            )}
          </TableBody>
            <TableFillerRows count={rowsPerPage - pagedJobs.length} columnCount={columns} />
        </Table>
      </div>

      <ListPager columnsId="workloads/jobs" currentPage={currentPage} totalPages={totalPages} total={sortedJobsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
