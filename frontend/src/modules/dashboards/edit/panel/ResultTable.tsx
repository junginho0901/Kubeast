import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Accordion } from '@/components/ui/Accordion'
import { Table, TableBody, TableHead, Td, Th } from '@/components/ui/Table'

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
    <Accordion title={t('dashboards.edit.qcard.resultTable')} open={open} onOpenChange={setOpen} data-testid="panel-result-table">
        {rows.length === 0 ? (
          <p className="text-xs text-fg-neutral-muted" data-testid="panel-result-table-empty">{t('dashboards.edit.qcard.resultEmpty')}</p>
        ) : (
          <div className="max-h-72 overflow-auto">
            <Table size="compact" className="text-left text-xs text-fg-neutral">
              <TableHead>
                <tr>
                  <Th className="font-medium">{t('dashboards.edit.qcard.colQuery')}</Th>
                  <Th className="font-medium">{t('dashboards.edit.qcard.colSeries')}</Th>
                  <Th className="font-medium">{t('dashboards.edit.qcard.colTime')}</Th>
                  <Th className="font-medium">{t('dashboards.edit.qcard.colValue')}</Th>
                </tr>
              </TableHead>
              <TableBody divided={false}>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <Td className="align-top">{r.refId}</Td>
                    <Td className="align-top [overflow-wrap:anywhere]">{r.name}</Td>
                    <Td className="align-top whitespace-nowrap">{r.time === undefined ? '' : timeText(r.time)}</Td>
                    <Td className="align-top">{r.value === null ? '' : String(r.value)}</Td>
                  </tr>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {total > rows.length && <p className="mt-2 text-xs text-fg-neutral-muted" data-testid="panel-result-table-cut">{t('dashboards.edit.qcard.resultCut', { shown: rows.length, total })}</p>}
    </Accordion>
  )
}
