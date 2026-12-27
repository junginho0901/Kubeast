import type { AIContextInput } from '@/hooks/useAIContext'
import { failureFields } from '@/utils/aiContext/readFailure'
import { failureText } from '@/utils/failureText'

// What the RED table under Explore tells the floating chat. Explore holds the screen's base layer, so this has a source of its own.

/** The table as drawn (names only, never a number), or the failed read with its reason; nothing while it reads or when the table is off. */
export function redTableLayer(i: { on: boolean; cluster: string; rows: { service: string; name: string }[] | null; error: unknown; source?: string }): AIContextInput | null {
  if (!i.on) return null
  const store = i.source ? { trace_store: i.source } : {}
  if (i.rows) {
    return { source: 'DrilldownRed', part: true, summary: `RED table · ${i.rows.length} rows`, data: { screen: 'drilldown_red', cluster: i.cluster, ...store, order: 'impact', top: i.rows.slice(0, 5).map((r) => ({ service: r.service, name: r.name })) } }
  }
  return i.error ? { source: 'DrilldownRed', part: true, summary: `RED table · could not be read (${failureText(i.error)})`, data: { screen: 'drilldown_red', cluster: i.cluster, ...store, state: 'failed', ...failureFields('', i.error) } } : null
}
