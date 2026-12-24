import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { PanelProps } from './common'
import { gridOf, sortedRows, type GridSort } from './datagrid'

// A datagrid panel, view only: the answer's series as a grid, a row a moment (newest last) and a column a series named by
// a letter as a spreadsheet does, the cells as read in the field's unit. Its queries are the panel's queries, so it asks
// the store nothing more than a table does; the 200 newest rows and 50 first columns are drawn and the rest counted.
// There is no cell to edit: Grafana's datagrid writes values the store never held.
export default function DatagridPanel({ panel, result, title, timezone }: PanelProps) {
  const { t } = useTranslation()
  const grid = gridOf(panel, result.frames)
  // a press on a header orders the drawn rows by that column (then the other way, then as they came); nothing is saved
  const [sort, setSort] = useState<GridSort | null>(null)
  const press = (column: number) => setSort((s) => (!s || s.column !== column ? { column, desc: false } : s.desc ? null : { column, desc: true }))
  const sortOf = (column: number): 'ascending' | 'descending' | 'none' => (sort?.column === column ? (sort.desc ? 'descending' : 'ascending') : 'none')
  const mark = (column: number) => (sort?.column === column ? (sort.desc ? ' ↓' : ' ↑') : '')
  const rows = sortedRows(grid.rows, sort)
  const time = (sec: number) => new Date(sec * 1000).toLocaleString(undefined, timezone && timezone !== 'browser' ? { timeZone: timezone === 'utc' ? 'UTC' : timezone } : undefined)
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="datagrid-panel">
      <div className="min-h-0 flex-1 overflow-auto" tabIndex={0} role="region" aria-label={title || t('dashboards.lists.grid.label')} data-list-bounded>
        <table role="grid" aria-readonly="true" aria-rowcount={grid.rows.length + 1} aria-colcount={grid.columns.length + 2} className="w-full border-separate border-spacing-0 text-left text-xs">
          <thead className="sticky top-0 bg-slate-800 text-slate-400">
            <tr>
              <th scope="col" className="border-b border-hairline px-1 py-0.5 font-medium">&nbsp;</th>
              <th scope="col" aria-sort={sortOf(-1)} className="border-b border-hairline px-2 py-0.5 font-medium">
                <button type="button" onClick={() => press(-1)} className="-my-0.5 min-h-6 font-medium" data-testid="datagrid-sort-time">{t('dashboards.lists.grid.time')}{mark(-1)}</button>
              </th>
              {grid.columns.map((c, i) => (
                <th key={c.letter} scope="col" aria-sort={sortOf(i)} className="border-b border-hairline px-2 py-0.5 text-right font-medium" data-testid="datagrid-column">
                  <button type="button" onClick={() => press(i)} title={c.name} className="font-medium" data-testid="datagrid-sort"><span className="line-clamp-2 min-w-[14ch] [overflow-wrap:anywhere]"><span className="text-slate-400">{c.letter}</span> <span className="text-ink">{c.name}</span>{mark(i)}</span></button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="text-slate-100">
            {rows.map((r, i) => (
              <tr key={r.at} data-testid="datagrid-row">
                <th scope="row" className="border-b border-hairline px-1 py-0.5 text-right font-normal text-slate-400">{grid.rowsLeft + i + 1}</th>
                <td className="whitespace-nowrap border-b border-hairline px-2 py-0.5 text-slate-400">{time(r.at)}</td>
                {r.cells.map((cell, c) => <td key={c} className="border-b border-hairline px-2 py-0.5 text-right font-mono tabular-nums" role="gridcell">{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(grid.rowsLeft > 0 || grid.columnsLeft > 0) && <p className="pt-1 text-xs text-slate-400" data-testid="datagrid-more">{t('dashboards.lists.grid.more', { rows: grid.rowsLeft, columns: grid.columnsLeft })}</p>}
    </div>
  )
}
