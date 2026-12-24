import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, ChevronRight } from '@/components/ui/icons'
import { ColumnsMenu } from '@/components/ColumnsMenu'
import CustomDropdown from '@/components/CustomDropdown'
import { PAGE_SIZES, setPageSize, usePageSize } from '@/utils/pageSize'

// Rows per page in a list table's footer — one choice shared by every list (utils/pageSize).
export function PageSizeSelect() {
  const { t } = useTranslation()
  const size = usePageSize()
  return (
    <div className="flex items-center gap-2" data-testid="page-size">
      <span className="whitespace-nowrap">{t('common.pageSize.label', { defaultValue: 'Rows per page' })}</span>
      <CustomDropdown
        size="sm"
        placement="up"
        className="w-24"
        testId="page-size-select"
        value={String(size)}
        onChange={(v) => setPageSize(v === 'fit' ? 'fit' : (Number(v) as 25 | 50 | 100))}
        options={PAGE_SIZES.map((s) => ({
          value: String(s),
          label: s === 'fit' ? t('common.pageSize.fit', { defaultValue: 'Fit' }) : String(s),
        }))}
      />
    </div>
  )
}

interface ListPagerProps {
  currentPage: number
  totalPages: number
  /** Rows after search and filters */
  total: number
  /** False while the list has no answer to count (its first read, another namespace's or cluster's): no 0 it did not count */
  counted?: boolean
  rowsPerPage: number
  onPageChange: (page: number) => void
  /** Off for a fixed page size: a section of a page that scrolls by design (the GPU overview, chart panels) or a window's list */
  showPageSize?: boolean
  /**
   * The footer ends a page across its width (a list page, or the list a page scrolls to the end of), where the floating
   * chat button rests on its right: its page buttons keep clear of it (index.css). A section or a window's list does not.
   */
  endsPage?: boolean
  testId?: string
  /**
   * The table's id for the Columns choice (utils/tableColumns): the address without its leading slash (`workloads/pods`), with
   * `#name` where a page has two tables. Every footer that shows the rows-per-page choice has one, and no two are the same;
   * the table it hides columns of is the one in this footer's parent.
   */
  columnsId?: string
}

// SEED's arrow buttons; the words are their names
const pagerButton = 'btn-row btn-field w-8 justify-center px-0 disabled:cursor-not-allowed'

// The footer of every list table: rows per page, the range shown and the page buttons — always there, also with
// one page or no rows, so a list never changes shape with its row count.
export function ListPager({ currentPage, totalPages, total, counted = true, rowsPerPage, onPageChange, showPageSize = true, endsPage = showPageSize, testId = 'list-pager', columnsId }: ListPagerProps) {
  const { t } = useTranslation()
  const rootRef = useRef<HTMLDivElement>(null)
  const pages = Math.max(1, totalPages)
  return (
    // wraps on a narrow screen (the rows-per-page choice, the range and the buttons do not fit 600 px in one row)
    // instead of widening the page
    <div ref={rootRef} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 border-t border-stroke-neutral-muted shrink-0" data-testid={testId} data-rows-per-page={rowsPerPage}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-fg-neutral-muted">
        {showPageSize && <PageSizeSelect />}
        {!counted
          ? t('common.paginationNotCounted', 'Showing - of -')
          : total === 0
          ? t('common.paginationEmpty', 'Showing 0 of 0')
          : t('common.paginationRange', {
              start: (currentPage - 1) * rowsPerPage + 1,
              end: Math.min(currentPage * rowsPerPage, total),
              total,
              defaultValue: 'Showing {{start}}-{{end}} of {{total}}',
            })}
      </div>
      {/* list-pager-pages: a footer that ends a page, kept clear of the floating chat button (index.css). The Columns button
          is on this side: with the detail drawer open the chat button rests over the left side's end. */}
      <div className={`${endsPage ? 'list-pager-pages ' : ''}flex items-center gap-2`}>
        {showPageSize && columnsId && <ColumnsMenu columnsId={columnsId} anchorRef={rootRef} />}
        <button type="button" onClick={() => onPageChange(Math.max(1, currentPage - 1))} disabled={currentPage <= 1} className={pagerButton} aria-label={t('common.prev', 'Previous')}>
          <ChevronLeft className="h-4 w-4" />
        </button>
        <span className="text-xs text-fg-neutral-muted min-w-[56px] text-center tabular-nums whitespace-nowrap">
          {Math.min(currentPage, pages)} / {pages}
        </span>
        <button type="button" onClick={() => onPageChange(Math.min(pages, currentPage + 1))} disabled={currentPage >= pages} className={pagerButton} aria-label={t('common.next', 'Next')}>
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}

// Previous and next for the rows of a state panel that hold more rows than a page (Grafana's perPage).
export function RowPager({ page, pages, onPage }: { page: number; pages: number; onPage: (p: number) => void }) {
  const { t } = useTranslation()
  if (pages <= 1) return null
  return (
    <div className="flex items-center justify-end gap-2 text-xs text-fg-neutral-muted" data-testid="row-pager">
      <button type="button" className="btn-row" disabled={page === 0} onClick={() => onPage(page - 1)} aria-label={t('dashboards.chart.pagePrev')}><ChevronLeft className="h-4 w-4" /></button>
      <span>{t('dashboards.chart.pageOf', { page: page + 1, pages })}</span>
      <button type="button" className="btn-row" disabled={page >= pages - 1} onClick={() => onPage(page + 1)} aria-label={t('dashboards.chart.pageNext')}><ChevronRight className="h-4 w-4" /></button>
    </div>
  )
}
