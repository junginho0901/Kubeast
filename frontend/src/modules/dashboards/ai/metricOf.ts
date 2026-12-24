import { analyze } from '../edit/builder/promql'
import { METRIC_NAME } from '../explore/completion'

// The metric a panel's query reads, for the label names the AI help sends along with the metric names: the builder's own
// reading of a query it understands, else (a broken query is what "fix" is pressed on) the first name written before a
// `{` or holding an underscore, which Prometheus's names rule accepts.
const BEFORE_BRACE = /([A-Za-z_:][A-Za-z0-9_:]*)\s*\{/
const WITH_UNDERSCORE = /\b([A-Za-z:][A-Za-z0-9:]*_[A-Za-z0-9_:]*)\b/

export function metricOf(queries: { expr?: string; store?: string; hide?: boolean }[]): string {
  for (const q of queries) {
    if (q.hide || (q.store && q.store !== 'prometheus')) continue
    const expr = q.expr ?? ''
    if (!expr.trim()) continue
    const read = analyze(expr)
    if (read.ok && read.state.metric) return read.state.metric
    const name = BEFORE_BRACE.exec(expr)?.[1] ?? WITH_UNDERSCORE.exec(expr)?.[1]
    if (name && METRIC_NAME.test(name)) return name
  }
  return ''
}
