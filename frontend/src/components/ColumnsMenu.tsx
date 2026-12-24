import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Columns3 } from 'lucide-react'
import { useAIContext } from '@/hooks/useAIContext'
import { useDismiss } from '@/hooks/useDismiss'
import { applyHidden, hiddenColumnsSummary, listColumns, setHidden, useHiddenColumns, type ColumnInfo } from '@/utils/tableColumns'

// The Columns choice in a list's footer: which columns of the table above it show, kept in this browser per table
// (utils/tableColumns). The table is the one in the footer's card, found where the footer stands; the choice is written
// on the table's scroll box (data-hide), so the page's own table code does not change. What it lists is read from the
// table's header when it opens, so a name is in the language on screen. A header cell without `data-col` (a checkbox
// column, an actions column) is not listed and never hidden; the name column and the one the list is sorted by show
// whatever was kept.

/** The floating chat is told, as a part of the page, which columns the person does not see — only while some are hidden, so it never
 *  reads a hidden value as shown. */
function HiddenColumnsLayer({ labels }: { labels: readonly string[] }) {
  useAIContext({ source: 'ListColumns', part: true, summary: hiddenColumnsSummary(labels), data: { hidden_columns: [...labels] } }, [labels.join('\u0000')])
  return null
}

const tableOf = (anchor: HTMLElement | null) => anchor?.parentElement?.querySelector('table') ?? null

export function ColumnsMenu({ columnsId, anchorRef }: { columnsId: string; anchorRef: RefObject<HTMLElement | null> }) {
  const { t } = useTranslation()
  const stored = useHiddenColumns(columnsId)
  const [open, setOpen] = useState(false)
  const [columns, setColumns] = useState<ColumnInfo[]>([])
  const [shownHidden, setShownHidden] = useState<string[]>([])
  const [listed, setListed] = useState(0)
  const boxRef = useRef<HTMLDivElement>(null)
  useDismiss(open, boxRef, setOpen)

  // before the paint, and again whenever the table's columns can have changed (its page rendered again): no dependency
  // list on purpose, and both setters bail out when nothing changed
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const table = tableOf(anchorRef.current)
    const hidden = applyHidden(table, stored).map((c) => c.label)
    setShownHidden((prev) => (prev.join('\u0000') === hidden.join('\u0000') ? prev : hidden))
    const count = listColumns(table).length
    setListed((prev) => (prev === count ? prev : count))
  })

  const toggle = useCallback(() => {
    if (!open) setColumns(listColumns(tableOf(anchorRef.current)))
    setOpen((v) => !v)
  }, [open, anchorRef])

  // closes when the table has gone away under it
  useEffect(() => {
    if (open && listed === 0) setOpen(false)
  }, [open, listed])

  if (listed === 0) return null
  const hiddenNow = new Set(stored)
  const label = shownHidden.length > 0
    ? t('common.columns.hiddenCount', { n: shownHidden.length, defaultValue: 'Columns ({{n}} hidden)' })
    : t('common.columns.button', 'Columns')
  const flip = (key: string) => setHidden(columnsId, hiddenNow.has(key) ? stored.filter((k) => k !== key) : [...stored, key])

  return (
    <div ref={boxRef} className="relative" data-testid="columns-menu">
      {shownHidden.length > 0 && <HiddenColumnsLayer labels={shownHidden} />}
      <button
        type="button"
        onClick={toggle}
        aria-haspopup="true"
        aria-expanded={open}
        data-testid="columns-button"
        className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-control text-xs text-slate-300 hover:bg-slate-700 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400"
      >
        <Columns3 className="w-3.5 h-3.5" aria-hidden="true" />
        {label}
      </button>
      {open && (
        <div role="group" aria-label={t('common.columns.button', 'Columns')} className="absolute bottom-full left-0 z-30 mb-1 max-h-72 min-w-48 overflow-auto rounded-lg border border-control bg-slate-800 py-1 shadow-xl">
          {columns.map((c) => {
            const why = c.locked === 'name' ? t('common.columns.name', 'This column always shows') : c.locked === 'sorted' ? t('common.columns.sorted', 'The list is sorted by this column') : undefined
            return (
              <label
                key={c.key}
                title={why}
                className={`flex items-center gap-2 px-3 py-1.5 text-xs ${c.locked ? 'opacity-50 cursor-default' : 'cursor-pointer hover:bg-slate-700/50'}`}
              >
                <input type="checkbox" data-testid={`column-${c.key}`} checked={c.locked ? true : !hiddenNow.has(c.key)} disabled={!!c.locked} onChange={() => flip(c.key)} />
                <span className="text-ink">{c.label}</span>
              </label>
            )
          })}
          <button
            type="button"
            data-testid="columns-show-all"
            disabled={stored.length === 0}
            onClick={() => setHidden(columnsId, [])}
            className="w-full px-3 py-1.5 mt-1 border-t border-hairline text-left text-xs text-slate-300 hover:bg-slate-700/50 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {t('common.columns.showAll', 'Show all')}
          </button>
        </div>
      )}
    </div>
  )
}
