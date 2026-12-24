import { useContext, type CSSProperties, type HTMLAttributes, type ReactNode, type TableHTMLAttributes, type TdHTMLAttributes, type ThHTMLAttributes } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown } from '@/components/ui/icons'
import { SortButton } from '@/components/SortButton'
import { TableSizeContext, type TableSize } from './tableSize'

export { TableFillerRows } from './TableFillerRows'
export { TableSkeletonRows } from './Skeleton'

type TableProps = TableHTMLAttributes<HTMLTableElement> & {
  /** page for a list page, dense for a table in a drawer or a panel, compact (rows of one text line, the type size the caller's) */
  size?: TableSize
  minWidth?: number | string
  fixed?: boolean
}

export function Table({ size = 'page', minWidth, fixed = false, className = '', style, ...rest }: TableProps) {
  return (
    <TableSizeContext value={size}>
      <table {...rest} className={['w-full', size === 'dense' ? 'text-xs' : size === 'page' ? 'text-sm' : '', fixed ? 'table-fixed' : '', className].filter(Boolean).join(' ')} style={minWidth === undefined ? style : { minWidth, ...style }} />
    </TableSizeContext>
  )
}

export function TableHead({ sticky = false, className = '', ...rest }: HTMLAttributes<HTMLTableSectionElement> & { sticky?: boolean; ref?: React.Ref<HTMLTableSectionElement> }) {
  return <thead {...rest} className={['text-fg-neutral-muted', sticky ? 'sticky top-0 z-10 bg-bg-layer-default' : '', className].filter(Boolean).join(' ')} />
}

export function TableBody({ divided = true, className = '', ...rest }: HTMLAttributes<HTMLTableSectionElement> & { divided?: boolean; ref?: React.Ref<HTMLTableSectionElement> }) {
  return <tbody {...rest} className={[divided ? 'divide-y divide-stroke-neutral-subtle' : '', className].filter(Boolean).join(' ') || undefined} />
}

const CELL: Record<TableSize, string> = { page: 'py-3 px-4', dense: 'py-1 px-2', compact: 'py-0.5 px-1' }
// The sort mark stands in the cell's padding, so a sortable column is no wider than its words. In the last column it
// stands before them: after them it would pass the table's edge where the column is narrow
const MARK: Record<TableSize, string> = {
  page: '-mr-4 in-[th:last-child]:order-first in-[th:last-child]:-ml-4 in-[th:last-child]:mr-0',
  dense: '-mr-2 in-[th:last-child]:order-first in-[th:last-child]:-ml-2 in-[th:last-child]:mr-0',
  compact: '',
}
const ALIGN = { left: 'text-left', center: 'text-center', right: 'text-right' } as const

type ThProps = Omit<ThHTMLAttributes<HTMLTableCellElement>, 'align' | 'width'> & {
  /** The order the table is in by this column, false for a sortable column it is not sorted by. Leave out for a plain header */
  sort?: 'asc' | 'desc' | false
  onSort?: () => void
  width?: number | string
  /** Folds away first on a narrow screen (col-low) */
  low?: boolean
  align?: keyof typeof ALIGN
  children?: ReactNode
}

export function Th({ sort, onSort, width, low = false, align = 'left', className = '', style, children, ...rest }: ThProps) {
  const sortable = sort !== undefined || onSort !== undefined
  const size = useContext(TableSizeContext)
  const mark = `h-3 w-3 shrink-0 ${MARK[size]}`
  return (
    <th
      aria-sort={sort === 'asc' ? 'ascending' : sort === 'desc' ? 'descending' : undefined}
      onClick={onSort}
      {...rest}
      className={[CELL[size], ALIGN[align], width === undefined ? '' : 'w-(--col-width)', low ? 'col-low' : '', sortable ? 'cursor-pointer' : '', className].filter(Boolean).join(' ')}
      // useAdaptiveTable writes and clears style.width, so the column's own width stands in a class
      style={width === undefined ? style : { '--col-width': typeof width === 'number' ? `${width}px` : width, ...style } as CSSProperties}
    >
      {sortable ? (
        <SortButton>
          {children}
          {sort === 'asc' && <ArrowUp className={mark} />}
          {sort === 'desc' && <ArrowDown className={mark} />}
          {/* can be sorted by, and is not */}
          {!sort && <ArrowUpDown className={`${mark} opacity-40`} data-sort-idle="" />}
        </SortButton>
      ) : children}
    </th>
  )
}

export function Td({ align, className = '', ...rest }: Omit<TdHTMLAttributes<HTMLTableCellElement>, 'align'> & { align?: keyof typeof ALIGN }) {
  const size = useContext(TableSizeContext)
  return <td {...rest} className={[CELL[size], align ? ALIGN[align] : '', className].filter(Boolean).join(' ')} />
}
