// VolumeAttachments 목록 테이블 + sort 헤더 + pagination
//
// frontend/src/pages/storage/VolumeAttachments.tsx 의 table JSX (sort header +
// tbody + 빈/로딩 상태 + pagination footer) 추출. useAdaptiveTable 의 ref/
// rowsPerPage 는 부모에서 hook 호출 후 props 로 전달.
// cluster-scoped 라 namespace 컬럼 없음. 7 컬럼 모두 sortable.
// **PV/Node 컬럼이 별도 ResourceDetail 열기** (PersistentVolume/Node 도메인으로
// 점프 — stopPropagation 으로 row click 안 발생). pagination 키 분기
// (common.pageSummary / common.pageSummaryEmpty / common.prev / common.next).
// min-w-[900px]. isError 분기는 부모에서 처리 (table 위에 amber 경고).

import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { VolumeAttachmentInfo } from '@/services/api'
import { ListPager } from '@/components/ui/TablePagination'
import {
  errorText,
  formatAge,
  statusBadgeTone,
  statusLabel,
  volumeAttachmentToRawJson,
  type SortKey,
} from './volumeAttachmentHelpers'
import { openOnPress } from '@/components/openOnPress'
import { sortHeaderProps } from '@/components/sortHeaderProps'
import { Badge } from '@/components/ui/Badge'
import { Table, TableBody, TableFillerRows, TableHead, TableSkeletonRows, Th } from '@/components/ui/Table'
import { TableEmptyRow } from '@/components/TableEmptyRow'
import { LinkButton } from '@/components/ui/LinkButton'

interface OpenDetailArgs {
  kind: string
  name: string
  namespace?: string
  rawJson?: Record<string, unknown>
}

interface Props {
  pagedVolumeAttachments: VolumeAttachmentInfo[]
  sortedVolumeAttachmentsLength: number
  isLoading: boolean
  sortKey: SortKey
  setSortKey: Dispatch<SetStateAction<SortKey>>
  sortDir: 'asc' | 'desc'
  setSortDir: Dispatch<SetStateAction<'asc' | 'desc'>>
  currentPage: number
  setCurrentPage: Dispatch<SetStateAction<number>>
  searching?: boolean
  totalPages: number
  rowsPerPage: number
  tableBodyRef: RefObject<HTMLDivElement | null>
  theadRef: RefObject<HTMLTableSectionElement | null>
  firstRowRef: RefObject<HTMLTableRowElement | null>
  openDetail: (args: OpenDetailArgs) => void
  tr: (key: string, fallback: string, options?: Record<string, any>) => string
}

export function VolumeAttachmentTable({
  pagedVolumeAttachments,
  sortedVolumeAttachmentsLength,
  isLoading,
  sortKey,
  setSortKey,
  sortDir,
  setSortDir,
  currentPage,
  setCurrentPage,
  searching,
  totalPages,
  rowsPerPage,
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
    <>
      <div ref={tableBodyRef} className="overflow-x-auto flex-1 min-h-0">
        <Table minWidth={900}>
          <TableHead ref={theadRef}>
            <tr>
              <Th className="select-none" {...sortHead('name')} sort={sortKey === 'name' && sortDir}>{tr('volumeattachments.table.name', 'Name')}</Th>
              <Th className="select-none" {...sortHead('attacher')} sort={sortKey === 'attacher' && sortDir}>{tr('volumeattachments.table.attacher', 'Attacher')}</Th>
              <Th className="select-none" {...sortHead('pv')} sort={sortKey === 'pv' && sortDir}>{tr('volumeattachments.table.persistentVolume', 'PersistentVolume')}</Th>
              <Th className="select-none" {...sortHead('node')} sort={sortKey === 'node' && sortDir}>{tr('volumeattachments.table.node', 'Node')}</Th>
              <Th className="select-none" {...sortHead('attached')} sort={sortKey === 'attached' && sortDir}>{tr('volumeattachments.table.attached', 'Attached')}</Th>
              <Th className="select-none" {...sortHead('error')} sort={sortKey === 'error' && sortDir}>{tr('volumeattachments.table.error', 'Error')}</Th>
              <Th low className="select-none" {...sortHead('age')} sort={sortKey === 'age' && sortDir}>{tr('volumeattachments.table.age', 'Age')}</Th>
            </tr>
          </TableHead>
          <TableBody>
            {pagedVolumeAttachments.map((va, idx) => {
              const status = statusLabel(va)
              const errors = errorText(va)
              return (
                <tr
                  key={va.name}
                  ref={idx === 0 ? firstRowRef : undefined}
                  className="hover:bg-bg-layer-default/30 cursor-pointer"
                  {...openOnPress(() => openDetail({ kind: 'VolumeAttachment', name: va.name, rawJson: volumeAttachmentToRawJson(va) }))}
                >
                  <td className="py-3 px-4 text-fg-neutral font-mono break-all">{va.name}</td>
                  <td className="py-3 px-4 text-fg-neutral break-all">{va.attacher || '-'}</td>
                  <td className="py-3 px-4 text-fg-neutral-muted">
                    {va.persistent_volume_name ? (
                      <LinkButton
                        className="underline break-all text-left"
                        onClick={(e) => {
                          e.stopPropagation()
                          openDetail({ kind: 'PersistentVolume', name: va.persistent_volume_name as string })
                        }}
                      >
                        {va.persistent_volume_name}
                      </LinkButton>
                    ) : '-'}
                  </td>
                  <td className="py-3 px-4 text-fg-neutral-muted">
                    {va.node_name ? (
                      <LinkButton
                        className="underline break-all text-left"
                        onClick={(e) => {
                          e.stopPropagation()
                          openDetail({ kind: 'Node', name: va.node_name as string })
                        }}
                      >
                        {va.node_name}
                      </LinkButton>
                    ) : '-'}
                  </td>
                  <td className="py-3 px-4">
                    <Badge tone={statusBadgeTone(status)}>{tr(`volumeattachments.status.${status}`, status)}</Badge>
                  </td>
                  <td className="py-3 px-4 text-fg-neutral max-w-[320px]">
                    <span className="block truncate" title={errors}>{errors}</span>
                  </td>
                  <td className="col-low py-3 px-4 text-fg-neutral-muted">{formatAge(va.created_at)}</td>
                </tr>
              )
            })}

            {!isLoading && pagedVolumeAttachments.length === 0 && (
              <TableEmptyRow colSpan={7} resource="volumeattachments" searching={searching} />
            )}

            {isLoading && (
              <TableSkeletonRows columns={7} label={tr('common.loading', 'Loading…')} />
            )}
          </TableBody>
          <TableFillerRows count={rowsPerPage - pagedVolumeAttachments.length} columnCount={7} />
        </Table>
      </div>

      <ListPager columnsId="storage/volumeattachments" currentPage={currentPage} totalPages={totalPages} total={sortedVolumeAttachmentsLength} rowsPerPage={rowsPerPage} onPageChange={setCurrentPage} />
    </>
  )
}
