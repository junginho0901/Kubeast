import { describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ warnings: undefined as string[] | undefined }))
vi.mock('../../api', () => ({
  queryApi: {
    // the metric has series; the comparison leaves none
    instant: async (_c: string, query: string) => ({ available: true, results: query.includes('>') ? [] : [{ metric: {}, value: [1, '1'] }], warnings: api.warnings }),
    labels: async () => ({ available: true, values: ['200'] }),
  },
  traceApi: {}, dashboardsApi: {}, QUERY_BASE: '/obs',
}))

import { explainEmpty } from './useConditionWhy'

const sent = { kind: 'prometheus', refId: 'A', cluster: 'c1', expr: 'x_total{code="200"} > 5', end: 1, start: 0, step: 60, instant: true } as never
const MIXED = "This store holds several clusters and this cluster has no cluster value, so the numbers may include other clusters': set it in Admin → Clusters."
const SERVICE = 'this metrics store is a Service: the cluster value and the tenant of its registration are not applied to queries, so the answer may hold other clusters\' series; name the store by its URL to have them applied'

describe('"Why is it empty?" beside a warning about the registration', () => {
  it('still judges the query: an answer that may hold more clusters is not a partial one', async () => {
    api.warnings = undefined
    const plain = await explainEmpty(sent, undefined, undefined)
    for (const w of [MIXED, SERVICE]) {
      api.warnings = [w]
      expect(await explainEmpty(sent, undefined, undefined)).toEqual(plain)
    }
    api.warnings = ['receive store unavailable']
    expect(await explainEmpty(sent, undefined, undefined)).not.toEqual(plain)
  })
})
