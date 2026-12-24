import { describe, expect, it } from 'vitest'

import { builderLayer, queryOfLayer } from './builderLayer'

describe('what the builder tells the chat', () => {
  it('gives the metric, its kind, the filters and the operations in order', () => {
    const l = builderLayer('histogram_quantile(0.95, sum by (le) (rate(x_bucket{job="a"}[5m])))', 'builder')
    expect(l).toEqual({
      mode: 'builder',
      query: 'histogram_quantile(0.95, sum by (le) (rate(x_bucket{job="a"}[5m])))',
      metric: 'x_bucket',
      metric_kind: 'histogramBucket',
      labels: [{ label: 'job', op: '=', value: 'a' }],
      operations: [
        { id: 'rate', params: ['5m'] },
        { id: 'sum', params: [], by: ['le'] },
        { id: 'histogram_quantile', params: ['0.95'] },
      ],
    })
  })

  it('gives the query alone in code mode', () => {
    expect(builderLayer('sum(up)', 'code')).toEqual({ mode: 'code', query: 'sum(up)' })
  })

  it('says why a query is left to the code box', () => {
    expect(builderLayer('rate(x[5m:1m])', 'builder')).toEqual({ mode: 'code', query: 'rate(x[5m:1m])', unsupported: { code: 'subquery' } })
    expect(builderLayer('foo(x)', 'builder').unsupported).toEqual({ code: 'function', detail: 'foo' })
  })

  it('uses the type the store keeps and lists the warnings', () => {
    const l = builderLayer('rate(g[5m])', 'builder', 'gauge')
    expect(l.metric_kind).toBe('gauge')
    expect(l.warnings).toEqual(['rateOnGauge'])
  })

  it('carries a second query inside the first', () => {
    const l = builderLayer('sum(a) / sum(b{k="v"})', 'builder')
    expect(l.operations?.[1].query?.metric).toBe('b')
    expect(l.operations?.[1].query?.labels).toEqual([{ label: 'k', op: '=', value: 'v' }])
  })

  it.each([
    'up{job="a"}',
    'sum by (pod) (rate(x_total{ns=~"a|b"}[5m]))',
    'sum(a) / sum(b{k="v"})',
    'topk(3, sum by (x) (rate(y[1m])))',
    'max without (i) (m) * 100',
  ])('writes %s back from the layer the same', (q) => {
    expect(queryOfLayer(builderLayer(q, 'builder'))).toBe(q)
  })

  it('writes nothing for a layer with no metric', () => {
    expect(queryOfLayer({})).toBeNull()
  })
})
