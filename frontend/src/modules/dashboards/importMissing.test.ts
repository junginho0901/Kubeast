import { describe, expect, it } from 'vitest'

import { missingOfImport } from './importMissing'
import type { Dashboard } from './model'

const doc = (panels: Record<string, { queries: { refId: string; store?: string; expr?: string }[] }>): Dashboard =>
  ({ apiVersion: 'v1', kind: 'Dashboard', metadata: {}, spec: { panels: Object.fromEntries(Object.entries(panels).map(([k, v]) => [k, { kind: 'timeseries', ...v }])) } }) as unknown as Dashboard
const names = (values: string[], over: { available?: boolean; truncated?: boolean } = {}) => ({ values, available: true, truncated: false, ...over })

describe('what an imported dashboard reads that the cluster does not have', () => {
  it('finds the missing metric of a query and counts the panels, variables and functions being no names', () => {
    const d = doc({
      a: { queries: [{ refId: 'A', expr: 'rate(node_cpu_seconds_total{job="$job"}[$__rate_interval])' }] },
      b: { queries: [{ refId: 'A', expr: 'up' }] },
      c: { queries: [{ refId: 'A', expr: 'sum(rate(node_cpu_seconds_total{instance=~"${instance}"}[5m])) by (mode)' }, { refId: 'B', expr: 'node_load1' }] },
    })
    expect(missingOfImport(d, names(['up']))).toEqual({ missing: ['node_cpu_seconds_total', 'node_load1'], panels: 2, unknown: false })
  })

  it('leaves out a query of another store', () => {
    const d = doc({ a: { queries: [{ refId: 'A', store: 'loki', expr: '{app="x"} |= "error"' }, { refId: 'B', store: 'prometheus', expr: 'up' }] } })
    expect(missingOfImport(d, names(['up']))).toEqual({ missing: [], panels: 0, unknown: false })
  })

  it('says unknown for a cut or unavailable list and for no document', () => {
    const d = doc({ a: { queries: [{ refId: 'A', expr: 'node_load1' }] } })
    expect(missingOfImport(d, names(['up'], { truncated: true })).unknown).toBe(true)
    expect(missingOfImport(d, names([], { available: false })).unknown).toBe(true)
    expect(missingOfImport(d, undefined).unknown).toBe(true)
    expect(missingOfImport(null, names(['up'])).unknown).toBe(true)
  })
})
