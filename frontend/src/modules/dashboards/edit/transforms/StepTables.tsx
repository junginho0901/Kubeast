import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { fieldName, rowCount, type Table } from '../../transforms/types'
import { visibleFields } from '../../transforms/nested'
import { FieldSelect } from '../controls'

export const SHOW_ROWS = 50
export const SHOW_COLUMNS = 20

const label = (t: Table, i: number): string => t.name || t.refId || String(i + 1)

function One({ title, tables, testId }: { title: string; tables: Table[]; testId: string }) {
  const { t } = useTranslation()
  const [at, setAt] = useState(0)
  const table = tables[Math.min(at, tables.length - 1)]
  if (!table) return <div className="min-w-0" data-testid={testId}><p className="text-xs font-semibold text-ink">{title}</p><p className="text-xs text-slate-400">{t('dashboards.edit.xform.noTables')}</p></div>
  const rows = rowCount(table)
  const fields = visibleFields(table).slice(0, SHOW_COLUMNS)
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid={testId}>
      <div className="flex items-center gap-2">
        <p className="text-xs font-semibold text-ink">{title}</p>
        {tables.length > 1 && <FieldSelect value={String(Math.min(at, tables.length - 1))} onChange={(v) => setAt(Number(v))} ariaLabel={t('dashboards.edit.xform.table')} options={tables.map((x, i) => ({ value: String(i), label: label(x, i) }))} />}
      </div>
      <div className="max-h-60 overflow-auto rounded-lg border border-hairline">
        <table className="w-full text-left text-xs text-ink">
          <thead className="text-slate-400">
            <tr>{fields.map((f, i) => <th key={i} className="px-2 py-1 font-medium whitespace-nowrap">{fieldName(f)}</th>)}</tr>
          </thead>
          <tbody>
            {Array.from({ length: Math.min(rows, SHOW_ROWS) }, (_, r) => (
              <tr key={r}>{fields.map((f, i) => <td key={i} className="px-2 py-0.5 whitespace-nowrap">{f.values[r] === null || f.values[r] === undefined ? '' : String(f.values[r])}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows > SHOW_ROWS && <p className="text-xs text-slate-400">{t('dashboards.edit.xform.showing', { shown: SHOW_ROWS, total: rows })}</p>}
    </div>
  )
}

/** A step's input and output side by side (below one another on a narrow screen), the first rows and columns of each. */
export default function StepTables({ before, after }: { before: Table[]; after: Table[] }) {
  const { t } = useTranslation()
  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2" data-testid="xform-before-after">
      <One title={t('dashboards.edit.xform.before')} tables={before} testId="xform-before" />
      <One title={t('dashboards.edit.xform.after')} tables={after} testId="xform-after" />
    </div>
  )
}
