import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

/** What a table needs to draw the check column of a bulk choice for its rows. */
export interface BulkColumn<R> {
  isChosen: (row: R) => boolean
  toggle: (row: R) => void
  /** why a row cannot be chosen (a namespace the server refuses writes in, the most reached), or undefined */
  shutReason: (row: R) => string | undefined
  /** the header box: the rows of this page */
  page: { all: boolean; some: boolean; disabled: boolean; toggle: () => void }
  /** the name a row's box is given for a screen reader */
  label: (row: R) => string
}

/**
 * The header cell of the check column. It holds a box, so the Columns menu leaves it out (a header with a box is not a
 * column of the list). The box chooses or drops the rows of this page only.
 */
export function BulkHeadCell<R>({ column }: { column: BulkColumn<R> }) {
  const { t } = useTranslation()
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = column.page.some && !column.page.all
  }, [column.page.some, column.page.all])
  return (
    <th className="w-[44px] py-3 pl-4 pr-0 text-left">
      <input
        ref={ref}
        type="checkbox"
        checked={column.page.all}
        disabled={column.page.disabled}
        onChange={column.page.toggle}
        aria-label={t('bulk.choosePage', { defaultValue: 'Choose the rows of this page' })}
        data-testid="bulk-check-page"
        className="h-4 w-4 cursor-pointer align-middle accent-primary-500 disabled:cursor-not-allowed"
      />
    </th>
  )
}

/** A row's check cell. A click or a key on the box stays out of the row, which opens the drawer. */
export function BulkCell<R>({ column, row }: { column: BulkColumn<R>; row: R }) {
  const chosen = column.isChosen(row)
  const reason = column.shutReason(row)
  // a chosen row can always be dropped, whatever shut the others
  const shut = reason !== undefined && !chosen
  return (
    <td className="w-[44px] py-3 pl-4 pr-0" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <input
        type="checkbox"
        checked={chosen}
        disabled={shut}
        title={shut ? reason : undefined}
        onChange={() => column.toggle(row)}
        aria-label={column.label(row)}
        data-testid="bulk-check"
        className="h-4 w-4 cursor-pointer align-middle accent-primary-500 disabled:cursor-not-allowed disabled:opacity-40"
      />
    </td>
  )
}
