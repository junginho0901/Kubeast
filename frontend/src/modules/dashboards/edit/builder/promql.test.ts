import { describe, expect, it } from 'vitest'

import { analyze, render, type UnsupportedCode } from './promql'
import { addOperation, emptyState, moveOperation, removeOperation, type BuilderState } from './model'

// The builder and the code box hold one query: what the builder reads of a query it writes back as the same text, and
// a query it cannot hold says why and is left as written.

// queries in the form the builder writes them: reading one and writing it again gives the same text
const CANONICAL = [
  'sum by (job) (x) + on (job) sum by (job) (y)',
  'a / ignoring (instance) b',
  'kube_pod_info * on (namespace, pod) group_left (node) kube_pod_status_phase',
  'a / on () group_right b',
  'up',
  'up{job="prometheus"}',
  'up{job="prometheus", instance!="a:9090"}',
  'node_cpu_seconds_total{mode=~"idle|iowait"}',
  'node_cpu_seconds_total{mode!~"idle"}',
  'rate(http_requests_total[5m])',
  'rate(http_requests_total{code=~"5.."}[$__rate_interval])',
  'irate(node_network_receive_bytes_total[1m])',
  'increase(http_requests_total[1h])',
  'delta(node_memory_MemFree_bytes[10m])',
  'avg_over_time(node_load1[$__interval])',
  'max_over_time(container_memory_working_set_bytes[1d])',
  'quantile_over_time(0.9, http_request_duration_seconds[5m])',
  'predict_linear(node_filesystem_avail_bytes[1h], 3600)',
  'sum(up)',
  'sum by (job) (up)',
  'sum without (instance) (up)',
  'avg by (namespace, pod) (container_memory_usage_bytes)',
  'max by (pod) (kube_pod_container_status_restarts_total)',
  'count by (phase) (kube_pod_status_phase == 1)',
  'sum by (pod) (rate(container_cpu_usage_seconds_total{namespace="web"}[5m]))',
  'sum by (le) (rate(http_request_duration_seconds_bucket[5m]))',
  'histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))',
  'histogram_quantile(0.99, sum by (le, route) (rate(http_request_duration_seconds_bucket{job="api"}[$__rate_interval])))',
  'topk(5, sum by (pod) (rate(container_cpu_usage_seconds_total[5m])))',
  'bottomk(3, node_filesystem_avail_bytes)',
  'quantile(0.5, node_load1)',
  'abs(node_timex_offset_seconds)',
  'round(node_load1, 0.1)',
  'clamp_min(node_filesystem_avail_bytes, 0)',
  'clamp(node_load1, 0, 10)',
  'sqrt(node_load1)',
  'up * 100',
  'node_memory_MemFree_bytes / 1024',
  'sum(rate(http_requests_total[5m])) * 60',
  '(up + 1) * 100',
  'up + 1 + 2',
  'sum(rate(http_requests_total{code=~"5.."}[5m])) / sum(rate(http_requests_total[5m]))',
  'sum by (pod) (rate(container_cpu_usage_seconds_total[5m])) / sum by (pod) (kube_pod_container_resource_limits{resource="cpu"})',
  '(sum(a) + sum(b)) / sum(c)',
  'sum(a) / (sum(b) + sum(c))',
  'node_memory_MemFree_bytes offset 1h',
  'rate(http_requests_total[5m] offset 1d)',
  'up{job="a\\"b"}',
  'up{path="c:\\\\dir"}',
  'sum(up) > 0',
  'rate(x[5m]) >= 1',
  'x ^ 2',
  'sum(rate(a:b:rate5m[5m]))',
  'sum by (a) (x{l="1"}) * 100 / 2',
]

describe('query to builder to query', () => {
  it.each(CANONICAL)('keeps %s', (q) => {
    const a = analyze(q)
    expect(a.ok, q).toBe(true)
    if (a.ok) expect(render(a.state)).toBe(q)
  })

  it('holds at least thirty queries', () => {
    expect(CANONICAL.length).toBeGreaterThanOrEqual(30)
  })
})

// spellings the builder reads and writes in its own form: the same state, so the same query as meant
const SPELLINGS: [string, string][] = [
  ['sum(up) by (job)', 'sum by (job) (up)'],
  ['sum(rate( http_requests_total [ 5m ] ))', 'sum(rate(http_requests_total[5m]))'],
  ['up{job = "a" , }', 'up{job="a"}'],
  ["up{job='a'}", 'up{job="a"}'],
  ['up{job=`a`}', 'up{job="a"}'],
  ['(up)', 'up'],
  ['x / (sum(b))', 'x / sum(b)'],
  ['x * (100)', 'x * 100'],
  ['round(x)', 'round(x)'],
]

describe('spellings it reads', () => {
  it.each(SPELLINGS)('%s is written %s', (q, want) => {
    const a = analyze(q)
    expect(a.ok, q).toBe(true)
    if (a.ok) expect(render(a.state)).toBe(want)
  })

  it('reads a grouping after the expression as before it', () => {
    const a = analyze('sum(up) by (job)')
    const b = analyze('sum by (job) (up)')
    expect(a).toEqual(b)
  })
})

describe('what a read gives', () => {
  it('names the metric, filters and operations in order', () => {
    const a = analyze('histogram_quantile(0.95, sum by (le) (rate(x_bucket{job="a"}[5m])))')
    expect(a).toEqual({
      ok: true,
      state: {
        metric: 'x_bucket',
        labels: [{ label: 'job', op: '=', value: 'a' }],
        operations: [
          { id: 'rate', params: ['5m'] },
          { id: 'sum', params: [], labels: ['le'] },
          { id: 'histogram_quantile', params: ['0.95'] },
        ],
      },
    })
  })

  it('holds a query that is a ratio of two as a nested query', () => {
    const a = analyze('sum(a) / sum(b{x="1"})')
    expect(a.ok && a.state.operations.map((o) => o.id)).toEqual(['sum', 'query'])
    if (a.ok) expect(a.state.operations[1].nested?.labels).toEqual([{ label: 'x', op: '=', value: '1' }])
  })

  it('holds a variable as a range, a number and a label value', () => {
    for (const q of ['rate(x[$__rate_interval])', 'topk($n, x)', 'up{job=~"$job"}', 'x * ${scale}', 'rate(x[${r:text}])']) expect(analyze(q).ok, q).toBe(true)
  })

  it('keeps a negative number', () => {
    const a = analyze('clamp_min(x, -1)')
    expect(a.ok && a.state.operations[0].params).toEqual(['-1'])
    expect(analyze('x * -1').ok).toBe(true)
  })
})

// what the builder cannot hold, each with the reason it gives
const REFUSED: [string, UnsupportedCode][] = [
  ['', 'empty'],
  ['   ', 'empty'],
  ['up # note', 'comment'],
  ['rate(x[5m:1m])', 'subquery'],
  ['max_over_time(rate(x[5m])[1h:])', 'subquery'],
  ['label_replace(up, "a", "$1", "b", "(.*)")', 'function'],
  ['x == bool 1', 'vectorMatching'],
  ['x / on (a) bool y', 'vectorMatching'],
  ['x / on (a) ignoring (b) y', 'vectorMatching'],
  ['x * on (a)', 'syntax'],
  ['x * on a y', 'syntax'],
  ['a and b', 'setOperator'],
  ['a or b', 'setOperator'],
  ['a unless b', 'setOperator'],
  ['x @ 1000', 'atModifier'],
  ['-x', 'unary'],
  ['1 + 2', 'numberExpression'],
  ['100 * x', 'scalarLeft'],
  ['x[5m]', 'rangeVector'],
  ['{job="a"}', 'noMetric'],
  ['{__name__="up"}', 'nameMatcher'],
  ['up{"a.b"="c"}', 'quotedLabel'],
  ['"text"', 'stringArgument'],
  ['rate(x)', 'argument'],
  ['sum(', 'syntax'],
  ['up{job="a"', 'syntax'],
  ['count_values("v", x)', 'function'],
]

describe('queries it leaves to the code box', () => {
  it.each(REFUSED)('%j is %s', (q, code) => {
    const a = analyze(q)
    expect(a.ok).toBe(false)
    if (!a.ok) expect(a.reason.code).toBe(code)
  })

  it('names the word it is about', () => {
    const a = analyze('label_replace(up, "a", "b", "c", "d")')
    expect(!a.ok && a.reason.detail).toBe('label_replace')
  })

  it('never throws on any text', () => {
    for (const q of ['(', ')', '{', '}', 'a{', '[', 'sum by', 'sum by (', 'x offset', '1e', '0x', '"', "'", '`', 'x{a=', 'x{a="b" c}', ',,,', '$', '${', '[[', '\\']) {
      expect(() => analyze(q), q).not.toThrow()
    }
  })
})

// the builder's own states written as code and read back give the same state
describe('builder to query to builder', () => {
  const states: [string, BuilderState][] = [
    ['one metric', emptyState('up')],
    ['filters', { metric: 'up', labels: [{ label: 'job', op: '=~', value: 'a|b' }, { label: 'env', op: '!=', value: 'dev' }], operations: [] }],
    ['rate then sum by', { metric: 'x_total', labels: [], operations: [{ id: 'rate', params: ['5m'] }, { id: 'sum', params: [], labels: ['pod'] }] }],
    ['rate, sum, times 100', { metric: 'x_total', labels: [], operations: [{ id: 'rate', params: ['5m'] }, { id: 'sum', params: [], labels: [] }, { id: 'scalar', params: ['*', '100'] }] }],
    ['plus then times', { metric: 'x', labels: [], operations: [{ id: 'scalar', params: ['+', '1'] }, { id: 'scalar', params: ['*', '2'] }] }],
    ['times then plus', { metric: 'x', labels: [], operations: [{ id: 'scalar', params: ['*', '2'] }, { id: 'scalar', params: ['+', '1'] }] }],
    ['topk', { metric: 'x', labels: [], operations: [{ id: 'topk', params: ['3'], labels: ['pod'] }] }],
    ['ratio', { metric: 'a', labels: [], operations: [{ id: 'sum', params: [], labels: [] }, { id: 'query', params: ['/'], nested: { metric: 'b', labels: [{ label: 'k', op: '=', value: 'v' }], operations: [{ id: 'sum', params: [], labels: [] }] } }] }],
    ['offset', { metric: 'x', labels: [], offset: '1h', operations: [{ id: 'sum', params: [], labels: [] }] }],
    ['without', { metric: 'x', labels: [], operations: [{ id: 'max', params: [], labels: ['instance'], without: true }] }],
  ]

  it.each(states)('%s', (_name, state) => {
    const text = render(state)
    expect(text.length).toBeGreaterThan(0)
    const back = analyze(text)
    expect(back.ok, text).toBe(true)
    if (back.ok) expect(back.state).toEqual(state)
  })

  it('writes nothing for a state with no metric', () => {
    expect(render(emptyState())).toBe('')
  })

  it('writes the label values with their quotes escaped', () => {
    expect(render({ metric: 'x', labels: [{ label: 'a', op: '=', value: 'q"\\' }], operations: [] })).toBe('x{a="q\\"\\\\"}')
  })
})

describe('editing the chain', () => {
  it('puts a range function first and refuses a second', () => {
    let s = addOperation(emptyState('x_total'), 'sum')
    s = addOperation(s, 'rate')
    expect(s.operations.map((o) => o.id)).toEqual(['rate', 'sum'])
    expect(addOperation(s, 'irate')).toBe(s)
    expect(render(s)).toBe('sum(rate(x_total[$__rate_interval]))')
  })

  it('moves and removes an operation', () => {
    let s = addOperation(addOperation(emptyState('x'), 'abs'), 'sqrt')
    s = moveOperation(s, 0, 1)
    expect(render(s)).toBe('abs(sqrt(x))')
    expect(moveOperation(s, 0, -1)).toBe(s)
    expect(render(removeOperation(s, 0))).toBe('abs(x)')
  })

  it('writes a range function that is not first as a subquery, which the builder would not read back', () => {
    const s: BuilderState = { metric: 'x', labels: [], operations: [{ id: 'abs', params: [] }, { id: 'rate', params: ['5m'] }] }
    expect(render(s)).toBe('rate(abs(x)[5m:])')
    expect(analyze(render(s)).ok).toBe(false)
  })
})
