// CronJob 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/workloads/CronJobs.tsx 의 table JSX (sort header + tbody +
// 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/rowsPerPage
// 는 부모에서 hook 호출 후 props 로 전달 (DOM 연결을 위해).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { CronJobInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import {
  formatAge,
  formatTimestamp,
  cronJobToWorkloadRawJson,
  nextRunOf,
  nextRunTitle,
  type SortKey,
} from './cronJobHelpers'
import { absoluteTitle } from '@/utils/time'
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
  pagedCronJobs: CronJobInfo[]
  sortedCronJobsLength: number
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

export function CronJobTable({
  pagedCronJobs,
  sortedCronJobsLength,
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
        <Table minWidth={1320} fixed>
          <TableHead ref={theadRef}>
            <tr>
              {showNamespaceColumn && <Th data-col="namespace" low width={140}>{tr('cronjobs.table.namespace', 'Namespace')}</Th>}
              <Th width={220} {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('cronjobs.table.name', 'Name')}</Th>
              <Th width={170} {...sortHead('schedule')} sort={sortKey === 'schedule' && sortDir}>{tr('cronjobs.table.schedule', 'Schedule')}</Th>
              <Th width={120} {...sortHead('suspend')} sort={sortKey === 'suspend' && sortDir}>{tr('cronjobs.table.suspend', 'Suspend')}</Th>
              <Th width={100} {...sortHead('active')} sort={sortKey === 'active' && sortDir}>{tr('cronjobs.table.active', 'Active')}</Th>
              <Th width={120} {...sortHead('lastSchedule')} sort={sortKey === 'lastSchedule' && sortDir}>{tr('cronjobs.table.lastSchedule', 'Last schedule')}</Th>
              <Th width={180}>{tr('cronjobs.table.nextRun', 'Next run')}</Th>
              <Th width={220} className="col-optional" {...sortHead('containers')} sort={sortKey === 'containers' && sortDir}>{tr('cronjobs.table.containers', 'Containers')}</Th>
              <Th width={240} className="col-optional" {...sortHead('images')} sort={sortKey === 'images' && sortDir}>{tr('cronjobs.table.images', 'Images')}</Th>
              <Th low width={90} {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('cronjobs.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedCronJobs.map((cronjob, idx) => (
              <tr
                    ref={idx === 0 ? firstRowRef : undefined}
                key={`${cronjob.namespace}/${cronjob.name}`}
                className="text-fg-neutral hover:bg-bg-layer-default/60 cursor-pointer"
                {...openOnPress(() => openDetail({
                  kind: 'CronJob',
                  name: cronjob.name,
                  namespace: cronjob.namespace,
                  rawJson: cronJobToWorkloadRawJson(cronjob),
                }))}
              >
                {showNamespaceColumn && <td className="col-low py-3 px-4 text-xs font-mono" title={cronjob.namespace}>{cronjob.namespace}</td>}
                <td className="py-3 px-4 font-medium text-fg-neutral"><span className="block truncate">{cronjob.name}</span></td>
                <td className="py-3 px-4 text-xs font-mono"><span className="block truncate">{cronjob.schedule || '-'}</span></td>
                <td className="py-3 px-4">
                  <Badge tone={cronjob.suspend ? 'warning' : 'positive'}>
                    {cronjob.suspend ? tr('common.yes', 'Yes') : tr('common.no', 'No')}
                  </Badge>
                </td>
                <td className="py-3 px-4 text-xs font-mono">{cronjob.active || 0}</td>
                <td className="py-3 px-4 text-xs font-mono" title={absoluteTitle(cronjob.last_schedule_time)}>{formatAge(cronjob.last_schedule_time)}</td>
                <td className="py-3 px-4 text-xs font-mono" title={nextRunTitle(cronjob, tr)}><span className="block truncate">{formatTimestamp(nextRunOf(cronjob))}</span></td>
                <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate">{(cronjob.containers || []).join(', ') || '-'}</span></td>
                <td className="col-optional py-3 px-4 text-xs font-mono"><span className="block truncate">{(cronjob.images || []).join(', ') || '-'}</span></td>
                <td className="col-low py-3 px-4 text-xs font-mono">{formatAge(cronjob.created_at)}</td>
              </tr>
            ))}
            {isLoading && (
              <TableSkeletonRows columns={showNamespaceColumn ? 10 : 9} label={tr('common.loading', 'Loading…')} />
            )}

            {sortedCronJobsLength === 0 && !isLoading && (
              <TableEmptyRow colSpan={showNamespaceColumn ? 10 : 9} resource="cronjobs" searching={searching} />
            )}
          </TableBody>
            <TableFillerRows count={rowsPerPage - pagedCronJobs.length} columnCount={9 + (showNamespaceColumn ? 1 : 0)} />
        </Table>
      </div>

      <ListPager columnsId="workloads/cronjobs" currentPage={currentPage} totalPages={totalPages} total={sortedCronJobsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </Card>
  )
}
