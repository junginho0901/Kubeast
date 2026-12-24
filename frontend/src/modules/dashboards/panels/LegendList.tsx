import { useEffect, useState, type ReactNode } from 'react'
import { LinkButton } from '@/components/ui/LinkButton'
import { Table } from '@/components/ui/Table'
import { TextField } from '@/components/ui/TextField'
import { useTranslation } from 'react-i18next'

import { tokenColor } from '../format'
import { LEGEND_SEARCH_FROM, legendCount } from './legendClick'
import { legendMatchesLabels, limitRows, type LegendLayout } from './legendLayout'
import { ariaSortOf, initialSort, nextSort, sortedRows, type LegendSort } from './legendSort'
import type { XYLegendState } from './useXYLegend'
import LegendSetButtons from './LegendSetButtons'
import { ValueMenuButton } from './ValueMenu'
import type { ValueItems } from './valueItems'

export interface LegendEntry {
  name: string
  token: string
  labels?: Record<string, string>
  /** The entry's ⋯ menu; the button shows only where it has items. */
  items?: ValueItems
  /** The value columns of the entry, in the order of `heads`: the text written and the number the column sorts by. */
  cols?: { text: string; num: number | null }[]
  /** What stands in place of the name button (the pie's variable select): the colour mark still shows and hides the entry. */
  nameNode?: ReactNode
}

// The legend of the panels that are not a time series (bar chart, pie, histogram, trend, XY chart, candlestick): the rows
// click as the time series legend's do (useXYLegend: a name keeps that series, Ctrl or Cmd and the colour mark show or hide
// one), take the same options (value columns, side, order, width, overflow) and the same limit and filter.
export default function LegendList({ entries, off, pick, layout, heads = [], inline = false, prefix, menuTestId, listClass = '', onDirty }: {
  entries: readonly LegendEntry[]
  /** The entries an override leaves out of the legend (hideFrom.legend): not listed, filtered or counted. */
  off?: ReadonlySet<number>
  pick?: XYLegendState
  layout: LegendLayout
  /** The column heads, in the order of every entry's `cols`; the first `layout.calcs.length` are the calculations. */
  heads?: readonly string[]
  /** The value cells follow the name on its own line (the pie's rows, which wrap in a narrow panel) instead of a table's columns. */
  inline?: boolean
  /** The start of the test ids and of the data attributes: "xy", "barchart", "histogram", "piechart". */
  prefix: string
  menuTestId: string
  /** Classes added to the list, which sets how tall the legend may grow. */
  listClass?: string
  /** Told while the filter holds text or a head was clicked (the viewer's own choice), so the frame keeps the drawing when the panel is far away. */
  onDirty?: (dirty: boolean) => void
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [all, setAll] = useState(false)
  const [clicked, setClicked] = useState<LegendSort | null | undefined>(undefined)
  const touched = query !== '' || clicked !== undefined
  useEffect(() => { onDirty?.(touched) }, [touched, onDirty])
  useEffect(() => () => onDirty?.(false), [onDirty])
  const listed = entries.map((_, i) => i).filter((i) => !off?.has(i))
  if (listed.length === 0) return null
  const searching = listed.length >= LEGEND_SEARCH_FROM
  const matched = searching ? legendMatchesLabels(listed.map((i) => entries[i]), query).map((k) => listed[k]) : listed
  const columns = heads.length > 0 && !inline
  const sort = clicked !== undefined ? clicked : initialSort(layout, layout.calcs)
  const ordered = columns ? sortedRows(matched, entries.map((e) => e.name), entries.map((e) => (e.cols ?? []).map((c) => c.num)), sort) : matched
  const { rows, more } = limitRows(ordered, layout.limit, all)
  const count = pick ? legendCount(pick.gone, ordered, listed.length) : null
  const nameClass = layout.wrap ? 'whitespace-normal [overflow-wrap:anywhere] text-left' : 'min-w-0 truncate'
  // the entry under the pointer or the keys' focus: the plot draws the others dimmed
  const focusOf = (i: number) => ({ onMouseEnter: () => pick?.onFocus(i), onMouseLeave: () => pick?.onFocus(null), onFocus: () => pick?.onFocus(i), onBlur: () => pick?.onFocus(null) })
  const menus = rows.some((i) => entries[i].items !== undefined)

  const nameCell = (e: LegendEntry, i: number) => {
    const dim = pick?.gone.has(i) ?? false
    const locked = pick?.locked.has(i) ?? false
    return (
      <div className="flex min-w-0 max-w-full items-center" {...focusOf(i)}>
        {pick ? (
          <>
            <button
              type="button"
              className={`flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-sm hover:bg-bg-neutral-weak/40 focus-visible:outline-2 focus-visible:outline-(--ui-focus)${dim ? ' opacity-50' : ''}`}
              title={t(locked ? 'dashboards.chart.toggleLocked' : 'dashboards.chart.toggleOne', { name: e.name })}
              aria-label={t(locked ? 'dashboards.chart.toggleLocked' : 'dashboards.chart.toggleOne', { name: e.name })}
              aria-pressed={!dim}
              aria-disabled={locked || undefined}
              data-testid={`${prefix}-legend-dot`}
              onClick={() => pick.onDot(i)}
            >
              <span className="inline-block h-2 w-2 rounded-full forced-color-adjust-none" style={{ background: tokenColor(e.token) }} />
            </button>
            {e.nameNode ?? (
              <button
                type="button"
                className="flex min-h-6 min-w-6 max-w-full items-center rounded-sm hover:bg-bg-neutral-weak/40 focus-visible:outline-2 focus-visible:outline-(--ui-focus) aria-[pressed=false]:opacity-50"
                aria-pressed={!dim}
                aria-disabled={locked || undefined}
                title={t(locked ? 'dashboards.chart.toggleLocked' : 'dashboards.chart.toggleSeries', { name: e.name })}
                aria-label={t(locked ? 'dashboards.chart.toggleLocked' : 'dashboards.chart.toggleSeries', { name: e.name })}
                data-testid={`${prefix}-legend-name`}
                onClick={(ev) => pick.onName(i, ev.ctrlKey || ev.metaKey)}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
                    ev.preventDefault()
                    pick.onName(i, true)
                  }
                }}
              >
                <span className={nameClass}>{e.name}</span>
              </button>
            )}
          </>
        ) : (
          <>
            <span aria-hidden className="mx-1 inline-block h-2 w-2 shrink-0 rounded-full forced-color-adjust-none" style={{ background: tokenColor(e.token) }} />
            {e.nameNode ?? <span className={nameClass}>{e.name}</span>}
          </>
        )}
      </div>
    )
  }
  const menuButton = (e: LegendEntry) => (e.items ? <ValueMenuButton name={e.name} items={e.items} testId={menuTestId} /> : null)
  const sortHead = (key: number, label: string) => (
    <button
      type="button"
      className="-my-0.5 flex min-h-6 w-full items-center justify-end gap-0.5 rounded-sm font-medium hover:bg-bg-neutral-weak/40 focus-visible:outline-2 focus-visible:outline-(--ui-focus)"
      title={t('dashboards.chart.sortBy', { name: label })}
      data-testid={`${prefix}-legend-sort`}
      onClick={() => setClicked(nextSort(sort, key))}
    >
      <span className="truncate">{label}</span>
      <span aria-hidden="true">{ariaSortOf(sort, key) === 'descending' ? '▼' : ariaSortOf(sort, key) === 'ascending' ? '▲' : ''}</span>
    </button>
  )
  const side = layout.right ? 'max-h-full min-h-0 min-w-0 shrink-0' : 'min-h-0'
  return (
    <div className={`flex flex-col gap-1 ${side}`} style={layout.right ? { width: layout.width ?? undefined, maxWidth: layout.width ? undefined : '40%' } : undefined} data-testid={`${prefix}-legend-box`} data-legend-side={layout.right ? 'right' : 'below'}>
      {searching && (
        <div className="flex flex-wrap items-center gap-2 px-1 py-0.5">
          <TextField
            size="xsmall"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('dashboards.chart.legendSearch')}
            aria-label={t('dashboards.chart.legendSearch')}
            className="min-w-32 flex-1"
            data-testid={`${prefix}-legend-search`}
          />
          {pick && <LegendSetButtons onAll={pick.onAll} onInvert={pick.onInvert} canInvert={pick.canInvert} prefix={prefix} />}
          {count && (
            <span className="shrink-0 font-mono tabular-nums" data-testid={`${prefix}-legend-count`}>
              <span aria-hidden="true">{t('dashboards.chart.legendCount', { n: count.n, of: count.of })}</span>
              <span className="sr-only" role="status">{t('dashboards.chart.legendCountSr', { n: count.n, of: count.of })}</span>
            </span>
          )}
        </div>
      )}
      {columns ? (
        <div className={`overflow-auto text-xs text-fg-neutral-muted ${listClass}`}>
          <Table size="dense" className="text-left" data-testid={`${prefix}-legend`}>
            <thead>
              <tr>
                <th scope="col" className="px-1 py-0.5 font-medium">{t('dashboards.chart.series')}</th>
                {heads.map((h, j) => <th key={`${h}-${j}`} scope="col" className="whitespace-nowrap py-0.5 pl-1.5 pr-0.5 text-right font-medium" aria-sort={ariaSortOf(sort, j)}>{sortHead(j, h)}</th>)}
                {menus && <th scope="col" className="w-7 px-0"><span className="sr-only">{t('dashboards.links.dataLinks')}</span></th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((i) => (
                <tr key={`${entries[i].name}-${i}`} className="group/vrow border-t border-stroke-neutral-muted" data-testid={`${prefix}-legend-row`} {...focusOf(i)}>
                  <td className="w-full min-w-[8ch] max-w-0 px-1">{nameCell(entries[i], i)}</td>
                  {heads.map((_, j) => <td key={j} className="whitespace-nowrap pl-1.5 pr-0.5 text-right font-mono tabular-nums text-fg-neutral" data-testid={`${prefix}-legend-value`}>{entries[i].cols?.[j]?.text ?? ''}</td>)}
                  {menus && <td className="w-7 px-0 text-right">{menuButton(entries[i])}</td>}
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : (
        <ul className={`flex gap-x-3 gap-y-0.5 overflow-auto text-xs text-fg-neutral-muted ${layout.right ? 'flex-col' : 'flex-wrap'} ${listClass}`} data-testid={`${prefix}-legend`}>
          {rows.map((i) => inline ? (
            <li key={`${entries[i].name}-${i}`} className={`group/vrow flex min-w-0 items-center gap-x-1.5 ${layout.wrap ? 'flex-wrap gap-y-0.5' : 'flex-nowrap'}`} data-testid={`${prefix}-legend-row`} {...focusOf(i)}>
              <span className={`flex max-w-full flex-1 items-center gap-1.5 ${layout.wrap ? 'min-w-[2rem]' : 'min-w-0'}`}>{nameCell(entries[i], i)}</span>
              {(entries[i].cols ?? []).map((c, j) => <span key={j} data-testid={`${prefix}-legend-value`} className="shrink-0 font-mono text-fg-neutral">{c.text}</span>)}
              <span className="ml-auto">{menuButton(entries[i])}</span>
            </li>
          ) : (
            <li key={`${entries[i].name}-${i}`} className="group/vrow flex min-w-0 items-center gap-1" data-testid={`${prefix}-legend-row`} {...focusOf(i)}>
              {nameCell(entries[i], i)}
              {menuButton(entries[i])}
            </li>
          ))}
        </ul>
      )}
      {layout.limit !== null && (more > 0 || all) && (
        <LinkButton size="xs" className="self-start px-1" data-testid={`${prefix}-legend-more`} aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? t('dashboards.chart.legendFewer', { count: layout.limit }) : t('dashboards.chart.legendMore', { count: more })}
        </LinkButton>
      )}
    </div>
  )
}
