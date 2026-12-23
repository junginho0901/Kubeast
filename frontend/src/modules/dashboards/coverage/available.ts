import { limitedOn, type Grants } from '../access'
import type { ObsSources } from '@/utils/obsSources'
import { SIGNALS, type SignalColumns } from './model'

// Whether the map is drawn at all, and which signal columns. "unknown" is not "off": while an answer has not come in
// the screen waits, and a source that is not known to be there is not drawn.

export type Availability =
  | { kind: 'ok'; columns: SignalColumns; rules: boolean }
  | { kind: 'waiting' }
  | { kind: 'off'; why: 'limited' | 'sources' }

export function availability(s: ObsSources, me: Grants | undefined, cluster: string): Availability {
  // a grant held to namespaces sees part of the cluster: a gap in a part is no gap of the cluster
  if (!me) return { kind: 'waiting' }
  if (limitedOn(me, cluster)) return { kind: 'off', why: 'limited' }
  if (s.any === 'unknown') return { kind: 'waiting' }
  const metrics = s.metrics.state === 'on' && !s.metrics.namespaceLimited
  const logs = s.logs.state === 'on' && s.logs.readable
  const traces = s.traces.state === 'on' && s.traces.readable
  const columns = Object.fromEntries(SIGNALS.map((x) => [x, false])) as SignalColumns
  if (metrics) for (const x of ['requests', 'errors', 'latency', 'saturation', 'dependencies'] as const) columns[x] = true
  if (logs) columns.logs = true
  if (traces) columns.dependencies = true
  if (!SIGNALS.some((x) => columns[x])) return { kind: 'off', why: 'sources' }
  return { kind: 'ok', columns, rules: metrics }
}
