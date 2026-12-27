import { describe, expect, it } from 'vitest'

import { explain, metricKind, suggestOperations, warnings } from './hints'
import { addOperation, emptyState, type BuilderState } from './model'
import { analyze } from './promql'

const state = (q: string): BuilderState => {
  const a = analyze(q)
  if (!a.ok) throw new Error(q)
  return a.state
}

describe('the kind of a metric', () => {
  it.each([
    ['http_requests_total', undefined, 'counter'],
    ['http_requests_total', 'gauge', 'gauge'],
    ['x', 'counter', 'counter'],
    ['x_bucket', 'histogram', 'histogramBucket'],
    ['x_count', 'histogram', 'counter'],
    ['x_sum', 'histogram', 'counter'],
    ['x_count', 'gaugehistogram', 'gauge'],
    ['x_sum', 'gaugehistogram', 'gauge'],
    ['x_count', 'summary', 'counter'],
    ['x_sum', 'summary', 'counter'],
    ['x_duration_seconds_bucket', undefined, 'histogramBucket'],
    ['x_duration_seconds', 'histogram', 'histogram'],
    ['x', 'summary', 'summary'],
    ['node_load1', 'gauge', 'gauge'],
    ['node_load1', undefined, 'unknown'],
    ['', undefined, 'unknown'],
    // a store that answers `unknown` or `untyped` has not said gauge
    ['foo_requests', 'unknown', 'unknown'],
    ['foo_requests', 'untyped', 'unknown'],
  ])('%s of type %s is %s', (name, type, kind) => {
    expect(metricKind(name, type)).toBe(kind)
  })
})

describe('the operations that suit a metric', () => {
  const ids = (kind: Parameters<typeof suggestOperations>[0], s: BuilderState) => suggestOperations(kind, s).map((h) => h.id)

  it('offers a rate of a counter first', () => {
    expect(ids('counter', emptyState('x_total'))).toEqual(['rate', 'increase', 'irate'])
  })

  it('walks a histogram through rate, sum by le and the quantile', () => {
    const b = emptyState('x_bucket')
    expect(ids('histogramBucket', b)).toEqual(['rate'])
    const r = addOperation(b, 'rate')
    expect(suggestOperations('histogramBucket', r)[0]).toEqual({ id: 'sum', reason: 'bucketSumByLe', labels: ['le'] })
    expect(ids('histogramBucket', state('sum by (le) (rate(x_bucket[5m]))'))).toEqual(['histogram_quantile', 'query'])
  })

  it('offers aggregations of a gauge and nothing before a metric is picked', () => {
    expect(ids('gauge', emptyState('g'))).toEqual(['sum', 'avg', 'max', 'avg_over_time', 'max_over_time'])
    expect(ids('gauge', emptyState())).toEqual([])
  })

  it('offers a sum and top k after a rate', () => {
    expect(ids('counter', state('rate(x_total[5m])'))).toEqual(['sum', 'topk', 'query'])
  })

  it('offers each operation once', () => {
    const all = suggestOperations('unknown', state('sum(rate(x[5m]))')).map((h) => h.id)
    expect(new Set(all).size).toBe(all.length)
  })
})

describe('the warnings of a chain', () => {
  it('says nothing of a rate of a metric whose kind the store does not know', () => {
    expect(warnings(state('rate(foo_requests[5m])'), metricKind('foo_requests', 'unknown'))).toEqual([])
  })

  const codes = (s: BuilderState, kind: Parameters<typeof warnings>[1]) => warnings(s, kind).map((w) => w.code)

  it('says a rate of a gauge and a counter read raw', () => {
    expect(codes(state('rate(g[5m])'), 'gauge')).toEqual(['rateOnGauge'])
    expect(codes(state('sum(c_total)'), 'counter')).toEqual(['counterRaw'])
  })

  it('says a quantile without le and a quantile of a plain metric', () => {
    expect(codes(state('histogram_quantile(0.9, sum by (job) (rate(x_bucket[5m])))'), 'histogramBucket')).toEqual(['quantileNeedsLe'])
    expect(codes(state('histogram_quantile(0.9, sum by (le) (rate(x_bucket[5m])))'), 'histogramBucket')).toEqual([])
    expect(codes(state('histogram_quantile(0.9, sum by (le) (rate(x[5m])))'), 'gauge')).toContain('quantileNeedsBucket')
  })

  it('says a range function that is not first, and an unfinished second query', () => {
    const late: BuilderState = { metric: 'x', labels: [], operations: [{ id: 'abs', params: [] }, { id: 'rate', params: ['5m'] }] }
    expect(codes(late, 'unknown')).toEqual(['rangeNotFirst'])
    const open: BuilderState = { metric: 'a', labels: [], operations: [{ id: 'query', params: ['/'], nested: emptyState() }] }
    expect(codes(open, 'unknown')).toEqual(['incompleteQuery'])
  })
})

describe('the query in words', () => {
  it('has a line for the metric, each filter and each operation, with its grouping', () => {
    const steps = explain(state('sum by (pod) (rate(x_total{job="a", env!="dev"}[5m]))'))
    expect(steps.map((s) => s.key)).toEqual(['metric', 'labelEq', 'labelNe', 'op.rate', 'op.sum'])
    expect(steps[3].params.range).toBe('5m')
    expect(steps[4].group).toEqual({ key: 'by', labels: 'pod' })
  })

  it('explains how series pair when the query names a matching', () => {
    const keys = (text: string) => explain(state(text)).map((s) => s.key)
    expect(keys('a * on (job) group_left (node) b')).toEqual(['metric', 'query', 'matchOn', 'groupLeft'])
    expect(keys('a / ignoring (pod) b')).toEqual(['metric', 'query', 'matchIgnoring'])
    expect(explain(state('a * on (job) group_left (node) b')).find((s) => s.key === 'groupLeft')?.params.extra).toBe('node')
  })

  it('says a scalar and a second query', () => {
    const steps = explain(state('sum(a) / sum(b) * 100'))
    expect(steps.map((s) => s.key)).toEqual(['metric', 'op.sum', 'query', 'scalar'])
    expect(steps[2].params).toEqual({ operator: '/', query: 'b' })
  })

  it('says nothing before a metric', () => {
    expect(explain(emptyState())).toEqual([])
  })
})
