import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { Frame } from '../../queries'
import { resultRows } from './readModes'
import { formatTime } from '../../zoneTime'

export const RESULT_TABLE_ROWS = 200

const timeText = (sec: number): string => formatTime(sec * 1000)

/** The preview's answer as rows (query, series, time, value), the first RESULT_TABLE_ROWS points; drawn only while open. */
export default function ResultTable({ frames }: { frames: readonly Frame[] }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const { rows, total } = open ? resultRows(frames, RESULT_TABLE_ROWS) : { rows: [], total: 0 }
  return (
    <details className="rounded-xl border border-hairline bg-slate-800" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)} data-testid="panel-result-table">
      <summary className="min-h-8 cursor-pointer select-none rounded-xl px-3 py-1.5 text-sm font-medium text-ink focus-visible:outline-2 focus-visible:outline-primary-400">{t('dashboards.edit.qcard.resultTable')}</summary>
      <div className="border-t border-hairline p-3">
        {rows.length === 0 ? (
          <p className="text-xs text-slate-400" data-testid="panel-result-table-empty">{t('dashboards.edit.qcard.resultEmpty')}</p>
        ) : (
          <div className="max-h-72 overflow-auto">
            <table className="w-full text-left text-xs text-ink">
              <thead className="text-slate-400">
                <tr>
                  <th className="pr-3 font-medium">{t('dashboards.edit.qcard.colQuery')}</th>
                  <th className="pr-3 font-medium">{t('dashboards.edit.qcard.colSeries')}</th>
                  <th className="pr-3 font-medium">{t('dashboards.edit.qcard.colTime')}</th>
                  <th className="font-medium">{t('dashboards.edit.qcard.colValue')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className="pr-3 align-top">{r.refId}</td>
                    <td className="pr-3 align-top [overflow-wrap:anywhere]">{r.name}</td>
                    <td className="pr-3 align-top whitespace-nowrap">{r.time === undefined ? '' : timeText(r.time)}</td>
                    <td className="align-top">{r.value === null ? '' : String(r.value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {total > rows.length && <p className="mt-2 text-xs text-slate-400" data-testid="panel-result-table-cut">{t('dashboards.edit.qcard.resultCut', { shown: rows.length, total })}</p>}
      </div>
    </details>
  )
}
