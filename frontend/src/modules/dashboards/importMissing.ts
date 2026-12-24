import { metricNamesOf } from './coverage/classify'
import type { Dashboard } from './model'

export type ClusterNames = { values?: string[]; available?: boolean; truncated?: boolean }

// A variable written in a query (`$job`, `${job}`, `[[job]]`, `$__rate_interval`) is no metric name.
const VARIABLE = /\$\{[^}]*\}|\[\[[^\]]*\]\]|\$[A-Za-z_][A-Za-z0-9_]*/g

/**
 * The metric names an imported dashboard reads that the cluster does not have, and how many panels read them.
 * Only queries of the Prometheus store (or of none named) are read. `unknown` is true when the cluster's names are not
 * known whole (not read, not available, or cut short), when nothing can be said of what is missing.
 */
export function missingOfImport(doc: Dashboard | null, names: ClusterNames | undefined): { missing: string[]; panels: number; unknown: boolean } {
  if (!doc || !names || !names.available || !names.values || names.truncated) return { missing: [], panels: 0, unknown: true }
  const have = new Set(names.values)
  const missing = new Set<string>()
  let panels = 0
  for (const panel of Object.values(doc.spec.panels ?? {})) {
    let lacks = false
    for (const q of panel.queries ?? []) {
      if (q.store && q.store !== 'prometheus') continue
      const expr = (q.expr ?? '').replace(VARIABLE, ' ')
      for (const n of metricNamesOf(expr)) {
        if (have.has(n)) continue
        missing.add(n)
        lacks = true
      }
    }
    if (lacks) panels++
  }
  return { missing: [...missing].sort(), panels, unknown: false }
}
