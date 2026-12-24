import { useTranslation } from 'react-i18next'

import { Table } from '@/components/ui/Table'
import type { Frame } from '../queries'
import { tokenColor } from '../format'
import type { SeriesField } from './common'
import { seriesRows } from './summary'
import { ValueMenuButton } from './ValueMenu'
import type { ValueItems } from './valueItems'

// A drawn panel's values as a table: what the panel menu's table view shows in place of the drawing (its text
// alternative), one row per series.
export default function SeriesTable({ fields, frames, caption, itemsOf }: { fields: SeriesField[]; frames: Frame[]; caption: string; itemsOf?: (index: number) => ValueItems }) {
  const { t } = useTranslation()
  const rows = seriesRows(fields, frames)
  return (
    <div className="h-full overflow-auto" data-list-bounded data-testid="panel-series-table">
      <Table size="dense" className="text-left">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 bg-bg-layer-default text-fg-neutral-muted">
          <tr>
            <th scope="col" className="px-2 py-1 font-medium">{t('dashboards.table.series')}</th>
            <th scope="col" className="px-2 py-1 text-right font-medium">{t('dashboards.table.last')}</th>
            <th scope="col" className="px-2 py-1 text-right font-medium">{t('dashboards.table.min')}</th>
            <th scope="col" className="px-2 py-1 text-right font-medium">{t('dashboards.table.max')}</th>
            <th scope="col" className="px-2 py-1 text-right font-medium">{t('dashboards.table.mean')}</th>
          </tr>
        </thead>
        <tbody className="text-fg-neutral">
          {rows.map((r, i) => (
            <tr key={`${r.name}-${i}`} className="group/vrow border-t border-stroke-neutral-muted">
              <th scope="row" className="px-2 py-1 font-normal">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: tokenColor(r.token) }} />
                  <span className="truncate">{r.name}</span>
                  {itemsOf && <ValueMenuButton name={r.name} items={itemsOf(i)} testId="timeseries-row-menu" chipTestId="timeseries-row-chip" linkTestId="timeseries-row-link" />}
                </span>
              </th>
              <td className="px-2 py-1 text-right font-mono">{r.last}</td>
              <td className="px-2 py-1 text-right font-mono">{r.min}</td>
              <td className="px-2 py-1 text-right font-mono">{r.max}</td>
              <td className="px-2 py-1 text-right font-mono">{r.mean}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  )
}
