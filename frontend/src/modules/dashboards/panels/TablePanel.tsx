import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { isShownUnit } from '@/utils/valueFormat'
import { useTranslation } from 'react-i18next'
import { Badge } from '@/components/ui/Badge'
import { IconButton } from '@/components/ui/IconButton'
import { LinkButton } from '@/components/ui/LinkButton'
import { Table } from '@/components/ui/Table'
import { Dialog } from '@/components/ui/Dialog'
import { TextField } from '@/components/ui/TextField'
import { ActionButton } from '@/components/ui/ActionButton'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Hash, Maximize2, Type } from '@/components/ui/icons'

import { displayValue, tokenColor } from '../format'
import { csvOfTable } from './csv'
import type { PanelProps } from './common'
import { cellStyleOf, clickSort, columnFieldOf, columnFooterLine, columnFooterOf, columnValues, fieldStyleOf, savedSortsOf, styleFieldOf, filterRows, findBoxShown, findRows, footerOf, footerSpecOf, inspectText, linkRowOf, nextSort, rowSelectOf, sortRowsBy, sparklinePath, splitRowItems, statusClass, STATUS_COLUMNS, tableOptionsOf, tableViewOf, type CellStyle, type SortKey, type TableColumn, type TableRow } from './table'
import { anyColumnWidth, cellClassOf, clampWidth, columnLayoutOf, columnStyle, DEFAULT_COLUMN_WIDTH, draggedWidth, FIT_HEADER_PX, fitFooterPx, fitPageSize, FIXED_TABLE_CLASS, frozenCountOf, frozenOffsets, headClassOf, inspectOf, MAX_COLUMN_WIDTH, MIN_COLUMN_WIDTH, pageFitsHeight, pageStartOf, pickColumns, readWidths, rowClassOf, rowNumberOf, tableClassOf, tableLayoutOf, textColorOf, widthsKeyOf, writeWidths } from './tableLayout'
import TableRows from './TableRows'
import SuggestInput from '@/components/ui/SuggestInput'
import { ariaRowCountOf, estimateRowHeight, lazyByKey, virtualizeRows } from './tableVirtual'
import { AIMarkdown } from '@/components/AIMarkdown'
import { useResourceDetail } from '@/components/ResourceDetailContext'
import { ValueMenuButton } from './ValueMenu'
import WithValueLinks from './WithValueLinks'
import { followRowLink, oneClickOf, rowClickFollows, rowFollowGate } from './oneClick'
import { rowQuestionsOf } from './rowQuestions'
import { itemCount, NO_VALUE_LINKS, withoutAsk, type ItemsFor, type MenuEntry } from './valueItems'
import TraceSearchTable from '../traces/TraceSearchTable'
import { isNestedField, nestedCellText, nestedOfKey, nestedRowOrder } from '../transforms/nested'
import { fieldName } from '../transforms/types'
import { CUSTOM_KEY } from '../edit/panel/optionTable'

// A table panel: a row a series (labels, then its last value in the field's unit), or of a TraceQL search a row a trace
// (TraceSearchTable). A column's header sorts by it, pressed again the other way; the header says which way
// (aria-sort). The table scrolls inside its panel. Its options (Grafana's names): a header or none, a footer reducing
// each value column, a value cell as plain text, a coloured background or a bar, a filter box for each column, rows to a page.
// A label column named code or status holding an HTTP status is a badge of its class, letters and colour.
// a table of this many rows or more has a find box above it

export default function TablePanel(props: PanelProps) {
  if ((props.result.traces?.length ?? 0) > 0) return <TraceSearchTable traces={props.result.traces ?? []} title={props.title} tookMs={Object.values(props.result.took ?? {})[0]} search={props.result.search} readKey={props.result.readKey} hiddenSpans={props.result.hiddenSpans} />
  // the grants the links need are read only where the dashboard gave the panel its environment
  if (!props.rowEnv || !props.cluster) return <SeriesTablePanel {...props} itemsFor={NO_VALUE_LINKS} />
  return <WithValueLinks rowEnv={props.rowEnv} cluster={props.cluster}>{(itemsFor) => <SeriesTablePanel {...props} itemsFor={itemsFor} />}</WithValueLinks>
}

function SeriesTablePanel({ panel, result, title, rowEnv, itemsFor, onDirty, csvRef, onViewer }: PanelProps & { itemsFor: ItemsFor }) {
  const { t } = useTranslation()
  const { open } = useResourceDetail()
  // what the table works out from the answer is kept while only a column's width, a sort, a filter, a page or an opened row changes (a column drag moves the pointer many times a second)
  const opts = useMemo(() => tableOptionsOf(panel), [panel])
  const view = useMemo(() => tableViewOf(panel, result), [panel, result])
  // the field that carries a group's nested rows is no column
  const allColumns = useMemo(() => {
    const carriers = new Set((result.tables ?? []).flatMap((t) => t.fields.filter(isNestedField).map(fieldName)))
    return carriers.size === 0 ? view.columns : view.columns.filter((c) => !carriers.has(c.label))
  }, [result.tables, view])
  const rows = view.rows
  const layout = useMemo(() => tableLayoutOf(panel), [panel])
  const panelStyle = cellStyleOf((((panel.ext ?? {})[CUSTOM_KEY] ?? {}) as { cellOptions?: unknown }).cellOptions)
  const styleOf = (c: TableColumn): CellStyle => c.config?.style ?? panelStyle
  // a column an override hides is no column of the table (the row's links still read it by name through allColumns)
  const columns = useMemo(() => pickColumns(allColumns, layout.columns).filter((c) => c.config?.hidden !== true), [allColumns, layout])
  const widthsKey = widthsKeyOf(title, columns.map((c) => c.label))
  const [dragged, setDragged] = useState<Record<string, number>>(() => readWidths(widthsKey))
  // the widths the table itself gave its columns, read when an edge takes the focus, for the separator's value
  const [measured, setMeasured] = useState<Record<string, number>>({})
  // columns kept at the left while the table scrolls sideways need widths to stand at, so the table is in fixed layout
  const frozen = Math.min(frozenCountOf(panel), columns.length)
  const fixed = anyColumnWidth(layout, columns, dragged) || frozen > 0
  const colWidths = columns.map((c) => columnStyle(layout, c.config, dragged[c.key], true)?.width ?? DEFAULT_COLUMN_WIDTH)
  const select = rowSelectOf(panel, allColumns, rowEnv?.variableNames)
  const selected = select ? rowEnv?.current?.(select.variable) ?? [] : []
  const links = rowEnv ? panel.fieldDefaults?.links : undefined
  // a row's console resources and links: those a cell's text names are that cell's link, the rest go to the row's ⋯ (a column of its own only where some row has one)
  // made when a row is first asked for and kept while the rows stay, so a long table makes them for the rows it draws and the ones the menu check walks to
  const selectKey = select?.key
  const itemsOfRow = useMemo(
    () => lazyByKey(rows, (r) => splitRowItems(columns, r, withoutAsk(itemsFor(linkRowOf(r, allColumns), r.labels ?? {}, links)), selectKey)),
    [rows, columns, allColumns, itemsFor, links, selectKey],
  )
  // "Ask AI about this row": the row's labels only, where the AI is on; it opens the floating chat with the question in its input
  const ask = rowEnv?.ask
  const questions = useMemo(
    () => (ask ? rowQuestionsOf(panel, result, title, (ti, labels) => t('dashboards.panel.askRowDraft', { title: ti, labels, interpolation: { escapeValue: false } }), { columns: allColumns, rows }) : new Map<string, string>()),
    [ask, panel, result, title, t, allColumns, rows],
  )
  const askOf = (key: string): MenuEntry[] => {
    const draft = questions.get(key)
    return ask && draft ? [{ key: 'ask-row', label: t('dashboards.panel.askRow'), testId: 'table-row-ask', onSelect: () => ask(draft) }] : []
  }
  // a row's one-click link (kept only where the menu would draw it): a click on the row follows it, the ⋯ and the keys still open the menu
  const navigate = rowEnv?.navigate
  const oneClickOfRow = (key: string) => { const items = itemsOfRow.get(key)?.rest; return navigate && items ? oneClickOf(items) : null }
  // with no grants, no links and no AI no row has a menu, so no row's items are made to find out
  const hasMenu = useMemo(() => (itemsFor === NO_VALUE_LINKS && !links && !ask ? false : rows.some((r) => itemCount(itemsOfRow.get(r.key)?.rest ?? { chips: [], links: [] }) > 0 || (!!ask && !!questions.get(r.key)))), [rows, itemsOfRow, itemsFor, links, ask, questions])
  // the viewer's own order; null draws the order the panel saved (options.sortBy)
  const [own, setSorts] = useState<SortKey[] | null>(null)
  const saved = useMemo(() => savedSortsOf(panel, columns), [panel, columns])
  const sorts = own ?? saved
  // an opened group's nested table sorts by one of its fields, three steps as the header does
  const [nestedSort, setNestedSort] = useState<SortKey[]>([])
  const [filter, setFilter] = useState<Record<string, string>>({})
  const [page, setPage] = useState(0)
  // the words typed in the find box above a table of ten rows or more
  const [find, setFind] = useState('')
  // a group of groupToNestedTable keeps its rows as a table of its own, shown under the row once the row is opened
  const [opened, setOpened] = useState<Set<string>>(new Set())
  // a row click waits out a double click before it follows its link; a table that goes away follows nothing
  const [gate] = useState(() => rowFollowGate())
  useEffect(() => gate.cancel, [gate])
  const nestedOfRow = (key: string) => nestedOfKey(result.tables, key)
  const hasNested = useMemo(() => rows.some((r) => nestedOfKey(result.tables, r.key) !== undefined), [rows, result.tables])
  const filtered = useMemo(() => filterRows(rows, filter), [rows, filter])
  const found = useMemo(() => findRows(filtered, columns, find), [filtered, columns, find])
  const matched = useMemo(() => sortRowsBy(found, columns, sorts), [found, columns, sorts])
  const hasFind = findBoxShown(rows.length, find)
  const narrowed = find.trim() !== '' || Object.values(filter).some((v) => v.trim() !== '')
  const noMatch = matched.length === 0 && rows.length > 0 && narrowed
  const clearNarrowing = () => { setFind(''); setFilter({}); setPage(0) }
  const valueLists = useMemo(() => (opts.filterable ? Object.fromEntries(columns.map((c) => [c.key, columnValues(rows, c.key)])) : {}) as Record<string, string[]>, [opts.filterable, columns, rows])
  // a row an override with applyToRow tints: the first coloured-background column of the row that has a colour
  const rowTint = (r: TableRow): string | undefined => {
    for (const c of columns) {
      const st = styleOf(c)
      const t = r.tokens[c.key]
      if (st.kind === 'color-background' && st.applyToRow && t) return t
    }
    return undefined
  }
  // pagination with no page size written takes as many rows a page as the table's height holds
  const fspec = useMemo(() => footerSpecOf(panel), [panel])
  const fit = pageFitsHeight(panel)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [bodyPx, setBodyPx] = useState(0)
  useEffect(() => {
    const el = scrollRef.current
    if (!fit || !el || typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(() => setBodyPx(el.clientHeight))
    watch.observe(el)
    setBodyPx(el.clientHeight)
    return () => watch.disconnect()
  }, [fit, noMatch])
  // the panel's footer, else the calculations written per column (custom.footer.reducers)
  const perColumn = useMemo(() => (opts.footer.show ? null : columnFooterOf(panel, columns)), [opts.footer.show, panel, columns])
  const footerPx = opts.footer.show ? fitFooterPx(fspec.calcs.length, fspec.countRows, layout.cellHeight) : perColumn && perColumn.calcs.length > 0 ? fitFooterPx(perColumn.calcs.length, false, layout.cellHeight) : 0
  const pageSize = fit && bodyPx > 0 ? fitPageSize(bodyPx - (opts.showHeader ? FIT_HEADER_PX : 0) - footerPx, layout.cellHeight) : opts.pageSize
  const pages = pageSize > 0 ? Math.max(1, Math.ceil(matched.length / pageSize)) : 1
  const at = Math.min(page, pages - 1)
  const shown = useMemo(() => (pageSize > 0 ? matched.slice(at * pageSize, (at + 1) * pageSize) : matched), [matched, pageSize, at])
  // frozen columns: each sticks at the left, after the widths of the ones before it (and of the open and row-number columns, which freeze with them)
  const lead = (hasNested ? 24 : 0) + (layout.rowNumbers ? 32 : 0)
  const offsets = frozenOffsets(colWidths, frozen, lead)
  const stick = (i: number): { position?: 'sticky'; left?: number; zIndex?: number } => (offsets[i] === undefined ? {} : { position: 'sticky', left: offsets[i], zIndex: 1 })
  const stickLead = (left: number): { position?: 'sticky'; left?: number; zIndex?: number } => (frozen > 0 ? { position: 'sticky', left, zIndex: 1 } : {})
  // a cell's whole value, opened by its inspect button
  const [inspected, setInspected] = useState<{ label: string; text: string } | null>(null)
  const inspectedText = useMemo(() => (inspected ? inspectText(inspected.text) : ''), [inspected])
  // a sort, a filter, a page, an opened row or an opened cell is the viewer's own: told to the frame, which then keeps this table drawn when it is far away
  const touched = own !== null || nestedSort.length > 0 || at > 0 || opened.size > 0 || inspected !== null || find !== '' || Object.values(filter).some((v) => v !== '')
  useEffect(() => { onDirty?.(touched) }, [touched, onDirty])
  useEffect(() => () => onDirty?.(false), [onDirty])
  // what the viewer typed in the find box is state for the floating chat, never the words
  const searching = find.trim() !== ''
  useEffect(() => { onViewer?.(searching ? { table_search: true } : undefined) }, [searching, onViewer])
  useEffect(() => () => onViewer?.(undefined), [onViewer])
  // the panel menu's CSV is the table as shown: visible columns in order, every row the find, the column filters and the sort leave (all pages)
  const csvInfo = useMemo(() => (c: TableColumn) => {
    const field = columnFieldOf(panel, c, result.frames)
    return { unit: field?.unit, shown: isShownUnit(field?.unit ?? ''), plain: field ? (n: number) => displayValue(n, field, panel.fieldDefaults?.noValue).text : undefined }
  }, [panel, result.frames])
  useEffect(() => {
    if (!csvRef) return
    csvRef.current = () => csvOfTable(columns, matched, csvInfo)
    return () => { csvRef.current = null }
  }, [csvRef, columns, matched, csvInfo])
  const inspectAll = inspectOf(panel)
  // the footer: a line for each calc, over the columns it is limited to (none: every value column)
  const footerColumns = useMemo(() => (fspec.fields.length > 0 ? columns.filter((c) => fspec.fields.includes(c.label)) : columns), [fspec, columns])
  const footers = useMemo(() => (perColumn ? perColumn.calcs.map((calc) => columnFooterLine(panel, result.frames, columns, matched, calc, perColumn.of)) : fspec.calcs.map((calc) => footerOf(panel, result.frames, footerColumns, matched, calc))), [perColumn, fspec, panel, result.frames, columns, footerColumns, matched])
  const footer = footers[0] ?? null
  // the lines the footer draws: one a calculation, and the count of rows
  const footerLineCount = footer ? footers.length + (!perColumn && fspec.countRows ? 1 : 0) : 0
  // dragging a column's edge: every column first keeps the width it has now, so one moving does not move the others' widths
  const latest = useRef(dragged)
  latest.current = dragged
  const drag = useRef<{ key: string; x: number; w: number } | null>(null)
  const widthsOfRow = (th: HTMLElement): Record<string, number> => {
    const out: Record<string, number> = {}
    for (const el of Array.from(th.parentElement?.querySelectorAll<HTMLElement>('th[data-col-key]') ?? [])) out[el.dataset.colKey ?? ''] = clampWidth(el.getBoundingClientRect().width)
    return out
  }
  const keepWidths = (next: Record<string, number>) => { latest.current = next; setDragged(next); writeWidths(widthsKey, next) }
  const resizeStart = (key: string, e: PointerEvent<HTMLElement>) => {
    const th = e.currentTarget.parentElement
    if (!th) return
    e.preventDefault()
    e.stopPropagation()
    const now = widthsOfRow(th)
    drag.current = { key, x: e.clientX, w: now[key] ?? clampWidth(th.getBoundingClientRect().width) }
    e.currentTarget.setPointerCapture?.(e.pointerId)
    setDragged({ ...now, ...latest.current })
  }
  const resizeMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current
    if (d) setDragged((w) => ({ ...w, [d.key]: draggedWidth(d.w, e.clientX - d.x) }))
  }
  const resizeEnd = (e: PointerEvent<HTMLElement>) => {
    if (!drag.current) return
    drag.current = null
    e.currentTarget.releasePointerCapture?.(e.pointerId)
    keepWidths(latest.current)
  }
  const resizeKey = (key: string, e: KeyboardEvent<HTMLElement>) => {
    const th = e.currentTarget.parentElement
    if (!th || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
    e.preventDefault()
    const now = { ...widthsOfRow(th), ...latest.current }
    keepWidths({ ...now, [key]: draggedWidth(now[key] ?? DEFAULT_COLUMN_WIDTH, (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 50 : 10)) })
  }
  const resizeReset = (key: string) => keepWidths(Object.fromEntries(Object.entries(latest.current).filter(([k]) => k !== key)))
  // a page of more than VIRTUAL_MIN_ROWS rows draws only the rows in view (TableRows)
  const headRef = useRef<HTMLTableSectionElement>(null)
  const footRef = useRef<HTMLTableSectionElement>(null)
  const virtual = virtualizeRows(shown.length)
  const openRows = useMemo(() => (virtual && opened.size > 0 ? shown.flatMap((r, i) => (opened.has(r.key) && nestedOfKey(result.tables, r.key) !== undefined ? [i] : [])) : []), [virtual, opened, shown, result.tables])
  const spanCount = columns.length + (hasNested ? 1 : 0) + (layout.rowNumbers ? 1 : 0) + (hasMenu ? 1 : 0)
  // the key moves and the window start again from the top where the rows change
  const bodyKey = `${JSON.stringify(sorts)}|${JSON.stringify(filter)}|${find}|${at}|${pageSize}`
  return (
    <div className="relative flex h-full min-h-0 flex-col" data-testid="table-panel">
      {hasFind && (
        <div className="flex items-center gap-2 pb-1 text-xs text-fg-neutral-muted">
          <TextField size="tiny" type="search" value={find} onChange={(e) => { setFind(e.target.value); setPage(0) }} aria-label={t('dashboards.panel.tableFind')} placeholder={t('dashboards.panel.tableFind')} className="w-full min-w-0 flex-1" data-testid="table-find" />
          <span role="status" className="shrink-0" data-testid="table-found">{t('dashboards.panel.tableFound', { shown: matched.length, total: rows.length })}</span>
        </div>
      )}
      {noMatch ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-sm text-fg-neutral-muted" data-testid="table-no-match">
          <span>{t('dashboards.panel.tableNoMatch')}</span>
          <ActionButton size="xsmall" onClick={clearNarrowing}>{t('dashboards.panel.tableClearFind')}</ActionButton>
        </div>
      ) : (
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto" data-list-bounded>
        <Table size="dense" className={fixed ? FIXED_TABLE_CLASS : tableClassOf(layout)} aria-rowcount={virtual ? ariaRowCountOf(shown.length, opts.showHeader, footerLineCount, openRows.length) : undefined}>
          <caption className="sr-only">{title}</caption>
          {opts.showHeader && (
            <thead ref={headRef} className="sticky top-0 z-20 bg-bg-layer-default text-fg-neutral-muted">
              <tr aria-rowindex={virtual ? 1 : undefined}>
                {hasNested && <th scope="col" className="w-6 bg-bg-layer-default px-0 py-0.5" style={stickLead(0)}><span className="sr-only">{t('dashboards.panel.tableRowOpen')}</span></th>}
                {layout.rowNumbers && <th scope="col" className="w-8 bg-bg-layer-default px-1 py-0.5 text-right font-medium" style={stickLead(hasNested ? 24 : 0)} data-testid="table-row-number-head">#</th>}
                {columns.map((c, ci) => {
                  const place = sorts.findIndex((s) => s.key === c.key)
                  const active = place >= 0
                  const mine = sorts[place]
                  const cl = columnLayoutOf(layout, c.config)
                  return (
                    <th key={c.key} scope="col" data-col-key={c.key} className={`relative px-1 py-0.5 font-medium ${offsets[ci] === undefined ? '' : 'bg-bg-layer-default'} ${headClassOf(cl, c.numeric)}`} style={{ ...columnStyle(layout, c.config, dragged[c.key], fixed), ...stick(ci) }} aria-sort={active && place === 0 ? (mine.desc ? 'descending' : 'ascending') : 'none'}>
                      <LinkButton
                        tone="neutral"
                        className={`inline-flex items-center gap-1 px-1 hover:text-fg-neutral hover:no-underline ${layout.wrapHeader ? 'whitespace-normal break-words text-left' : ''}`}
                        onClick={(e) => setSorts(clickSort(own, saved, c.key, c.numeric, e.ctrlKey || e.metaKey || e.shiftKey))}
                      >
                        {layout.typeIcons && (c.numeric ? <Hash aria-hidden className="h-3 w-3" data-testid="table-type-icon" data-type="number" /> : <Type aria-hidden className="h-3 w-3" data-testid="table-type-icon" data-type="string" />)}
                        {c.config?.title ?? c.label}
                        {active && (mine.desc ? <ArrowDown aria-hidden className="h-3 w-3" /> : <ArrowUp aria-hidden className="h-3 w-3" />)}
                        {active && sorts.length > 1 && <span aria-hidden className="text-t1" data-testid="table-sort-place">{place + 1}</span>}
                      </LinkButton>
                      {opts.filterable && (
                        <SuggestInput
                          type="search"
                          value={filter[c.key] ?? ''}
                          suggestions={valueLists[c.key] ?? []}
                          onChange={(v) => { setFilter({ ...filter, [c.key]: v }); setPage(0) }}
                          aria-label={t('dashboards.panel.tableFilter', { column: c.label })}
                          placeholder={t('dashboards.panel.tableFilterShort')}
                          title={t('dashboards.panel.tableFilterHint')}
                          size="tiny"
                          className="mt-0.5 h-6! w-full min-w-0"
                          data-testid="table-panel-filter"
                        />
                      )}
                      <span
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={t('dashboards.panel.tableResize', { column: c.label })}
                        aria-valuemin={MIN_COLUMN_WIDTH}
                        aria-valuemax={MAX_COLUMN_WIDTH}
                        aria-valuenow={dragged[c.key] ?? measured[c.key] ?? columnStyle(layout, c.config, undefined, true)?.width ?? DEFAULT_COLUMN_WIDTH}
                        onFocus={(e) => { const th = e.currentTarget.parentElement; if (th) setMeasured((m) => ({ ...m, ...widthsOfRow(th) })) }}
                        tabIndex={0}
                        className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize touch-none select-none hover:bg-fg-brand/60 focus-visible:bg-fg-brand/60 focus-visible:outline-none"
                        data-testid="table-col-resize"
                        onPointerDown={(e) => resizeStart(c.key, e)}
                        onPointerMove={resizeMove}
                        onPointerUp={resizeEnd}
                        onPointerCancel={resizeEnd}
                        onDoubleClick={() => resizeReset(c.key)}
                        onKeyDown={(e) => resizeKey(c.key, e)}
                      />
                    </th>
                  )
                })}
                {hasMenu && <th scope="col" className="w-8 px-0 py-0.5 font-medium"><span className="sr-only">{t('dashboards.links.rowLinks')}</span></th>}
              </tr>
            </thead>
          )}
          <TableRows key={bodyKey} shown={shown} virtual={virtual} scrollRef={scrollRef} headRef={headRef} footRef={footRef} hasHeader={opts.showHeader} spanCount={spanCount} rowHeight={estimateRowHeight(layout.cellHeight)} openRows={openRows}
            draw={(r, ri, nav) => { const nested = nestedOfRow(r.key); const isOpen = opened.has(r.key); return (
              <>
              <tr {...nav.rowProps} className={`group/vrow border-t border-stroke-neutral-muted outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-(--ui-focus) ${rowClassOf(layout, ri)} ${oneClickOfRow(r.key) ? 'cursor-pointer' : ''}`} data-testid="table-panel-row"
                style={rowTint(r) ? { background: `color-mix(in srgb, ${tokenColor(rowTint(r))} 22%, transparent)` } : undefined}
                onClick={(e) => { const one = oneClickOfRow(r.key); gate.click(e, !!one && !!navigate && rowClickFollows(e), () => { if (one && navigate) followRowLink(one, navigate) }) }}>
                {hasNested && (
                  <td className={`w-6 px-0 py-1 ${frozen > 0 ? 'bg-bg-layer-basement' : ''}`} style={stickLead(0)}>
                    {nested && (
                      <IconButton size="tiny" aria-expanded={isOpen} aria-label={isOpen ? t('dashboards.panel.tableRowClose') : t('dashboards.panel.tableRowOpen')} data-testid="table-nested-toggle"
                        icon={isOpen ? <ChevronDown aria-hidden className="h-3 w-3" /> : <ChevronRight aria-hidden className="h-3 w-3" />}
                        onClick={() => setOpened((s) => { const n = new Set(s); if (n.has(r.key)) n.delete(r.key); else n.add(r.key); return n })} />
                    )}
                  </td>
                )}
                {layout.rowNumbers && <td className={`px-1 py-1 text-right font-mono text-fg-neutral-muted ${frozen > 0 ? 'bg-bg-layer-basement' : ''}`} style={stickLead(hasNested ? 24 : 0)} data-testid="table-row-number">{rowNumberOf(pageStartOf(at, pageSize), ri)}</td>}
                {columns.map((c, ci) => {
                  const text = r.cells[c.key]
                  const badge = !c.numeric && STATUS_COLUMNS.has(c.label.toLowerCase()) ? statusClass(text ?? '') : null
                  const token = r.tokens[c.key]
                  const share = c.numeric ? r.shares[c.key] : null
                  const st = styleOf(c)
                  const cell = token ? st.kind : 'auto'
                  const cl = columnLayoutOf(layout, c.config)
                  // a column whose override gives it links: its first link, followed from the cell
                  const colLink = st.kind !== 'data-links' && c.config?.links?.length && text !== undefined ? itemsFor(linkRowOf(r, allColumns), r.labels ?? {}, c.config.links).links[0] : undefined
                  // a data links cell names the links instead of the value (only the addresses that may be followed come back,
                  // and as plain text those with a name nothing filled)
                  const cellItems = st.kind === 'data-links' ? itemsFor(linkRowOf(r, allColumns), r.labels ?? {}, c.config?.links ?? panel.fieldDefaults?.links) : undefined
                  const cellLinks = cellItems?.links ?? []
                  const cellUnfilled = cellItems?.unfilled ?? []
                  // the column's link that cannot be followed: the cell stays text and says which name
                  const colUnfilled = st.kind !== 'data-links' && c.config?.links?.length && !colLink ? itemsFor(linkRowOf(r, allColumns), r.labels ?? {}, c.config.links).unfilled?.[0] : undefined
                  const styled = styleFieldOf(panel, c)
                  const look = styled ? fieldStyleOf(r.cells[allColumns.find((x) => x.label === styled)?.key ?? '']) : {}
                  const inner = (
                    <>
                      {badge ? (
                        <span className="inline-flex items-center gap-1" data-testid="table-status-badge" data-class={badge.text}>
                          <span aria-hidden className="inline-block h-2 w-2 rounded-full forced-color-adjust-none" style={{ background: tokenColor(badge.token) }} />
                          {text} <span className="text-fg-neutral-muted">{badge.text}</span>
                        </span>
                      ) : cell === 'gauge' && token && share !== null ? (
                        <span className="flex items-center justify-end gap-2" data-testid="table-cell-bar" data-share={share.toFixed(3)} data-mode={st.mode}>
                          {st.mode === 'lcd' ? (
                            <span aria-hidden className="flex h-2 w-16 gap-px forced-colors:border forced-colors:border-solid" data-testid="table-cell-lcd">
                              {Array.from({ length: 10 }, (_, i) => <span key={i} className="block h-full flex-1 forced-color-adjust-none" style={{ background: i < Math.round(share * 10) ? tokenColor(token) : 'var(--color-slate-700)' }} />)}
                            </span>
                          ) : (
                            <span aria-hidden className="h-2 w-16 overflow-hidden rounded-sm bg-bg-neutral-weak forced-colors:border forced-colors:border-solid">
                              <span className="block h-full forced-color-adjust-none" style={{ width: `${share * 100}%`, background: st.mode === 'gradient' ? `linear-gradient(90deg, transparent, ${tokenColor(token)})` : tokenColor(token) }} />
                            </span>
                          )}
                          {st.valueDisplay !== 'hidden' && text}
                        </span>
                      ) : cellLinks.length + cellUnfilled.length > 0 ? (
                        <span className="inline-flex flex-wrap gap-2" data-testid="table-cell-data-links">
                          {cellUnfilled.map((l, k) => <span key={`u${k}`} title={l.name} data-testid="address-as-text">{l.title}</span>)}
                          {cellLinks.map((link, k) => <LinkButton key={k} className="text-left" onClick={(e) => { e.stopPropagation(); if (navigate) followRowLink(link, navigate) }}>{link.title}</LinkButton>)}
                        </span>
                      ) : colLink ? (
                        <LinkButton className="text-left" data-testid="table-column-link"
                          onClick={(e) => { e.stopPropagation(); if (navigate) followRowLink(colLink, navigate) }}>{text}</LinkButton>
                      ) : colUnfilled ? (
                        <span title={colUnfilled.name} data-testid="address-as-text">{text}</span>
                      ) : st.kind === 'sparkline' && (r.series?.[c.key]?.length ?? 0) >= 2 ? (
                        <span className="flex items-center justify-end gap-2" data-testid="table-cell-spark">
                          <svg aria-hidden width="64" height="16" viewBox="0 0 64 16" className="forced-color-adjust-none">
                            <path d={sparklinePath(r.series?.[c.key] ?? [], 64, 16)} fill="none" strokeWidth="1.5" stroke={tokenColor(token ?? 'series-1')} />
                          </svg>
                          {!st.hideValue && text}
                        </span>
                      ) : st.kind === 'markdown' && text !== undefined && text !== '-' ? (
                        <div className="prose prose-invert prose-sm max-w-none" data-testid="table-cell-markdown"><AIMarkdown linkAddresses>{text}</AIMarkdown></div>
                      ) : st.kind === 'pill' && text !== undefined && text !== '-' ? (
                        <Badge data-testid="table-cell-pill" style={token ? { background: `color-mix(in srgb, ${tokenColor(token)} 22%, transparent)` } : undefined}>{text}</Badge>
                      ) : st.kind === 'json-view' && text !== undefined && text.startsWith('{') ? (
                        <code className="whitespace-pre-wrap break-all font-mono" data-testid="table-cell-json">{text}</code>
                      ) : select && select.key === c.key && rowEnv?.choose && text !== undefined && text !== '-' ? (
                        <LinkButton data-testid="table-row-select"
                          pressed={selected.length === 1 && selected[0] === text} aria-label={t('dashboards.links.rowSelect', { variable: select.variable, value: text })}
                          onClick={() => rowEnv.choose?.(select.variable, [text])}>{text}</LinkButton>
                      ) : itemsOfRow.get(r.key)?.cells[c.key] ? (
                        <LinkButton className="text-left" data-testid="table-cell-link" data-kind={itemsOfRow.get(r.key)?.cells[c.key]?.kind}
                          aria-label={t('dashboards.links.rowChip', { kind: itemsOfRow.get(r.key)?.cells[c.key]?.kind, name: text })}
                          onClick={() => { const chip = itemsOfRow.get(r.key)?.cells[c.key]; if (chip) open({ kind: chip.kind, name: chip.name, namespace: chip.namespace }) }}>{text}</LinkButton>
                      ) : text}
                      {(c.config?.inspect ?? inspectAll) && text !== undefined && text !== '-' && (
                        <IconButton size="tiny" className="ml-1 align-middle" data-testid="table-cell-inspect" icon={<Maximize2 aria-hidden className="h-3 w-3" />}
                          aria-label={t('dashboards.panel.tableInspect', { column: c.label })} onClick={(e) => { e.stopPropagation(); setInspected({ label: c.label, text }) }} />
                      )}
                    </>
                  )
                  // Tooltip from field: another column's value in this row as the cell's title
                  const tipColumn = st.tooltipField ? allColumns.find((x) => x.label === st.tooltipField) : undefined
                  const tip = tipColumn ? r.cells[tipColumn.key] : layout.hoverOverflow ? text : undefined
                  return (
                    <td
                      key={c.key}
                      className={`${cellClassOf(cl, c.numeric)} ${offsets[ci] === undefined ? '' : 'bg-bg-layer-basement'}`}
                      style={{ ...columnStyle(layout, c.config, dragged[c.key], fixed), ...stick(ci), ...(cell === 'color-background' && token ? { background: `color-mix(in srgb, ${tokenColor(token)} 22%, transparent)` } : {}), ...(cell === 'color-text' && token ? { color: textColorOf(token) } : {}), ...(look.background ? { background: `color-mix(in srgb, ${tokenColor(look.background)} 22%, transparent)` } : {}), ...(look.color ? { color: textColorOf(look.color) } : {}), ...(look.bold ? { fontWeight: 700 } : {}) }}
                      data-testid={cell === 'color-background' ? 'table-cell-tinted' : cell === 'color-text' ? 'table-cell-colored-text' : undefined}
                      title={tip}
                    >
                      {layout.maxRowHeight > 0 ? <div className="overflow-auto" style={{ maxHeight: layout.maxRowHeight }} data-testid="table-cell-capped">{inner}</div> : inner}
                    </td>
                  )
                })}
                {hasMenu && <td className="w-8 px-0 py-1 text-right"><ValueMenuButton name={r.cells[columns[0]?.key] ?? ''} items={itemsOfRow.get(r.key)?.rest ?? { chips: [], links: [] }} after={askOf(r.key)} testId="table-row-menu" /></td>}
              </tr>
              {nested && isOpen && (
                <tr data-testid="table-nested-row" aria-rowindex={nav.nestedIndex}>
                  <td colSpan={spanCount} className="bg-bg-layer-basement/40 px-2 py-1">
                    <Table size="dense" className="text-left" data-testid="table-nested">
                      <thead className="text-fg-neutral-muted">
                        <tr>{nested.fields.map((f, k) => {
                          const on = nestedSort[0]?.key === String(k)
                          return (
                            <th key={k} scope="col" className={`px-1 py-0.5 font-medium ${f.type === 'number' ? 'text-right' : ''}`} aria-sort={on ? (nestedSort[0].desc ? 'descending' : 'ascending') : 'none'}>
                              <LinkButton tone="neutral" className="inline-flex items-center gap-1 px-1 hover:text-fg-neutral hover:no-underline" data-testid="table-nested-sort"
                                onClick={() => setNestedSort(nextSort(nestedSort, String(k), f.type === 'number', false))}>
                                {fieldName(f)}
                                {on && (nestedSort[0].desc ? <ArrowDown aria-hidden className="h-3 w-3" /> : <ArrowUp aria-hidden className="h-3 w-3" />)}
                              </LinkButton>
                            </th>
                          )
                        })}</tr>
                      </thead>
                      <tbody className="text-fg-neutral">
                        {nestedRowOrder(nested, nestedSort[0] ? Number(nestedSort[0].key) : null, !!nestedSort[0]?.desc).map((k) => (
                          <tr key={k} className="border-t border-stroke-neutral-muted">
                            {nested.fields.map((f, j) => <td key={j} className={`px-1 py-0.5 ${f.type === 'number' ? 'text-right font-mono' : ''}`}>{nestedCellText(f.values[k])}</td>)}
                          </tr>
                        ))}
                      </tbody>
                    </Table>
                  </td>
                </tr>
              )}
              </>
            ) }} />
          {footer && (
            <tfoot ref={footRef} className="sticky bottom-0 z-20 bg-bg-layer-default text-fg-neutral" data-testid="table-panel-footer">
              {footers.map((f, fi) => (
                <tr key={f.calc} className="border-t border-stroke-neutral-muted" data-testid="table-footer-line" aria-rowindex={virtual ? ariaRowCountOf(shown.length, opts.showHeader, 0, openRows.length) + fi + 1 : undefined}>
                  {hasNested && <td />}
                  {layout.rowNumbers && <td />}
                  {columns.map((c, i) => (
                    <td key={c.key} className={`${cellClassOf(columnLayoutOf(layout, c.config), c.numeric)} ${c.numeric ? '' : 'text-fg-neutral-muted'} ${offsets[i] === undefined ? '' : 'bg-bg-layer-default'}`} style={{ ...columnStyle(layout, c.config, dragged[c.key], fixed), ...stick(i) }}>
                      {f.cells[c.key] ?? (!c.numeric && i === 0 ? t(`dashboards.edit.optv.${f.calc}`, f.calc) : '')}
                    </td>
                  ))}
                  {hasMenu && <td />}
                </tr>
              ))}
              {!perColumn && fspec.countRows && (
                <tr className="border-t border-stroke-neutral-muted" data-testid="table-footer-count" aria-rowindex={virtual ? ariaRowCountOf(shown.length, opts.showHeader, 0, openRows.length) + footers.length + 1 : undefined}>
                  {hasNested && <td />}
                  {layout.rowNumbers && <td />}
                  <td className="px-2 py-1 text-fg-neutral-muted" colSpan={Math.max(1, columns.length)}>{t('dashboards.panel.tableCountRows', { count: matched.length })}</td>
                  {hasMenu && <td />}
                </tr>
              )}
            </tfoot>
          )}
        </Table>
      </div>
      )}
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 pt-1 text-xs text-fg-neutral-muted" data-testid="table-panel-pager">
          <ActionButton size="xsmall" disabled={at === 0} onClick={() => setPage(at - 1)}>{t('dashboards.panel.tablePrev')}</ActionButton>
          <span aria-live="polite">{t('dashboards.panel.tablePage', { page: at + 1, pages })}</span>
          <ActionButton size="xsmall" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>{t('dashboards.panel.tableNext')}</ActionButton>
        </div>
      )}
      {inspected && (
        <Dialog
          title={t('dashboards.panel.tableInspect', { column: inspected.label })}
          size="lg"
          body="scroll"
          testId="table-inspect"
          onClose={() => setInspected(null)}
          footer={<ActionButton autoFocus onClick={() => setInspected(null)}>{t('dashboards.panel.tableInspectClose')}</ActionButton>}
        >
          <pre className="whitespace-pre-wrap break-all font-mono text-xs text-fg-neutral">{inspectedText}</pre>
        </Dialog>
      )}
    </div>
  )
}
