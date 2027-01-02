import type { Panel } from '../model'
import type { PanelResult } from './common'
import { pickColumns, tableLayoutOf } from './tableLayout'
import { tableViewOf, type TableColumn, type TableRow } from './table'
import { askLabelsOf, askNamesOf } from './valueItems'
import { measuredLabels } from '@/utils/scrapeLabels'

/** What "Ask AI about this row" puts in the chat's input for each row (by its key): the panel's title and the row's labels, and only the labels
 * whose name is a label of the answer and whose column the table shows. Never a cell, a number or a hidden column. A row with no such label has none. */
export function rowQuestionsOf(
  panel: Panel,
  result: Pick<PanelResult, 'frames' | 'tables' | 'labelColumns'>,
  title: string,
  draft: (title: string, labels: string) => string,
  view: { columns: TableColumn[]; rows: TableRow[] } = tableViewOf(panel, result),
): Map<string, string> {
  const shown = pickColumns(view.columns, tableLayoutOf(panel).columns)
  const names = askNamesOf(result.frames, shown, result.labelColumns)
  const out = new Map<string, string>()
  for (const r of view.rows) {
    const labels = askLabelsOf(r.labels && measuredLabels(r.labels), names)
    if (labels) out.set(r.key, draft(title, labels))
  }
  return out
}
