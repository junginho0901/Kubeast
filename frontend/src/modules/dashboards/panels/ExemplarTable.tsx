import { Table } from '@/components/ui/Table'
import { ActionButton } from '@/components/ui/ActionButton'
import { useTranslation } from 'react-i18next'

import type { ExemplarPoint } from '../exemplars'
import { formatValue, formattedText } from '../format'
import { formatTime } from '../zoneTime'
import type { SeriesField } from './common'

// A time series panel's exemplars as a table, under its series in the table view (the drawing's text alternative): one
// row a point in time order, at most the points the panel draws, each with a button that opens its trace.
export default function ExemplarTable({ points, field, caption, openTrace }: { points: ExemplarPoint[]; field?: SeriesField; caption: string; openTrace?: (traceId: string) => void }) {
  const { t } = useTranslation()
  return (
    <div className="overflow-auto" data-list-bounded data-testid="panel-exemplar-table">
      <Table size="dense" className="text-left">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 bg-bg-layer-default text-fg-neutral-muted">
          <tr>
            <th scope="col" className="px-2 py-1 font-medium">{t('dashboards.exemplars.time')}</th>
            <th scope="col" className="px-2 py-1 font-medium">{t('dashboards.table.series')}</th>
            <th scope="col" className="px-2 py-1 text-right font-medium">{t('dashboards.exemplars.value')}</th>
            <th scope="col" className="px-2 py-1 font-medium">{t('dashboards.exemplars.traceId')}</th>
          </tr>
        </thead>
        <tbody className="text-fg-neutral">
          {points.map((p, i) => (
            <tr key={`${p.refId}-${p.t}-${i}`} className="border-t border-stroke-neutral-muted">
              <td className="whitespace-nowrap px-2 py-1">{formatTime(p.t * 1000)}</td>
              <th scope="row" className="max-w-[16rem] truncate px-2 py-1 font-normal" title={p.seriesName}>{p.seriesName}</th>
              <td className="px-2 py-1 text-right font-mono">{formattedText(formatValue(p.v, field?.unit, field?.decimals))}</td>
              <td className="px-2 py-1 font-mono">
                {!p.traceId ? '-'
                  : openTrace
                    ? <ActionButton size="xsmall" className="font-mono" onClick={() => openTrace(p.traceId as string)} aria-label={t('dashboards.exemplars.openTrace', { id: p.traceId })} data-testid="exemplar-open">{p.traceId}</ActionButton>
                    : p.traceId}
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  )
}
