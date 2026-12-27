import type { Panel, Query } from '../model'
import { panelRequests, type PanelContext } from '../queries'

// The queries of a panel as the preview reads them, the dashboard's variables ($namespace) and the range's own
// ($__rate_interval, $__interval) written in. The explanation reads the panel's queries through the query pool, which
// knows no variable: text with a $name in it is a parse error there, or a read of nothing. A query that cannot be written
// (a textbox's value stands for a name) is sent empty, so it is not read; one the panel does not send (hidden, another
// store) stays as it is.
export function resolveQueries(panel: Panel, ctx: Omit<PanelContext, 'widthPx'>, queries: Query[]): Query[] {
  const requests = panelRequests({ ...panel, queries }, { ...ctx, widthPx: 600 })
  return queries.map((q) => {
    const r = requests.find((x) => x.refId === q.refId)
    if (r && r.kind !== 'skipped' && r.kind !== 'trace') return { ...q, expr: r.expr }
    return r?.kind === 'skipped' && r.reason === 'textboxValue' ? { ...q, expr: '' } : q
  })
}
