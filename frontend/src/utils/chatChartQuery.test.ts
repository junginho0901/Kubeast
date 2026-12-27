import { describe, expect, it } from 'vitest'
import { chartCallsOf, chartQueryOf, chartsOf, type ChatChartData } from './chatChart'

// The query behind a chat graph that a module may keep: only a graph a prometheus_query call drew, with the query the
// call sent and the window it ran over (tool-server handlePrometheusQuery writes start and end as RFC 3339 times, and
// the chart keeps the trimmed promql it ran); never a graph of anything else, nor its points.

const START = '2026-12-04T00:00:00Z'
const at = (hours: number) => new Date(Date.parse(START) + hours * 3_600_000).toISOString().replace('.000Z', 'Z')
const chart = (over: Partial<ChatChartData> = {}): ChatChartData => ({
  title: 'CPU by pod',
  unit: 'cores',
  promql: 'sum by (pod) (rate(container_cpu_usage_seconds_total[5m]))',
  start: START,
  end: at(6),
  step_seconds: 180,
  common_labels: {},
  series: [{ label: 'pod=web', points: [[1, 0.2], [2, 0.3]] }],
  hidden_series: 0,
  truncated: false,
  ...over,
})
const promCall = (args: Record<string, unknown> = {}, c: ChatChartData = chart()) => ({
  function: 'prometheus_query',
  args: { promql: c.promql, chart: true, title: c.title, unit: c.unit, ...args },
  result: '',
  chart: c,
})

describe('the query of a prometheus_query graph', () => {
  it('is its PromQL, title and unit, over the window back from now that the call ran', () => {
    expect(chartQueryOf(promCall({ since: '6h' }))).toEqual({
      store: 'prometheus',
      expr: 'sum by (pod) (rate(container_cpu_usage_seconds_total[5m]))',
      title: 'CPU by pod',
      unit: 'cores',
      range: { from: 'now-6h', to: 'now' },
    })
  })

  it('is none when it holds a placeholder for a masked value: that is not the query that ran', () => {
    for (const held of ['<REDACTED:password>', '<EMAIL_1>']) {
      expect(chartQueryOf(promCall({ since: '6h' }, chart({ promql: `up{owner="${held}"}` })))).toBeNull()
    }
  })

  it('writes the window back from now in its largest whole unit, the default hour too', () => {
    const span = (hours: number, args: Record<string, unknown> = {}) => chartQueryOf(promCall(args, chart({ end: at(hours) })))?.range
    expect(span(1)).toEqual({ from: 'now-1h', to: 'now' })
    expect(span(1.5, { since: '90m' })).toEqual({ from: 'now-90m', to: 'now' })
    expect(span(48, { since: '48h' })).toEqual({ from: 'now-2d', to: 'now' })
    expect(span(24, { since_time: '24h' })).toEqual({ from: 'now-1d', to: 'now' })
    expect(span(45 / 3600)).toEqual({ from: 'now-45s', to: 'now' })
  })

  it('keeps the times it ran over for a call that named a time', () => {
    expect(chartQueryOf(promCall({ since_time: START, until_time: at(6) }))?.range).toEqual({ from: START, to: at(6) })
    expect(chartQueryOf(promCall({ until_time: at(6) }))?.range).toEqual({ from: START, to: at(6) })
    expect(chartQueryOf(promCall({ since_time: START }))?.range).toEqual({ from: START, to: at(6) })
  })

  it('names the cluster it ran on as its tool result says (access.cluster), and none when that says none', () => {
    expect(chartQueryOf({ ...promCall({ since: '6h' }), access: { cluster: 'kind-b', user: 'u1' } })?.cluster).toBe('kind-b')
    for (const access of [undefined, {}, { cluster: '' }, { cluster: 7 }, 'kind-b']) {
      expect(chartQueryOf({ ...promCall({ since: '6h' }), access })).not.toHaveProperty('cluster')
    }
  })

  it('is the query the call sent, spaces around it aside', () => {
    expect(chartQueryOf(promCall({ promql: `  ${chart().promql}\n` }))?.expr).toBe(chart().promql)
    expect(chartQueryOf(promCall({}, chart({ unit: '', title: '' })))).toMatchObject({ unit: '', title: '' })
  })
})

describe('a graph without a known query', () => {
  it('has none: a log or trace graph, a call of no chart tool, a chart with no call name', () => {
    const c = chart()
    expect(chartQueryOf({ function: 'loki_query', args: { logql: c.promql, chart: true }, chart: c })).toBeNull()
    expect(chartQueryOf({ function: 'traces_metrics', args: { traceql: c.promql, chart: true }, chart: c })).toBeNull()
    expect(chartQueryOf({ function: 'issues', args: { promql: c.promql }, chart: c })).toBeNull()
    expect(chartQueryOf({ args: { promql: c.promql }, chart: c })).toBeNull()
    expect(chartQueryOf({ chart: c })).toBeNull()
  })

  it('has none when the chart names another query than the call sent, or none at all', () => {
    expect(chartQueryOf(promCall({ promql: 'up' }))).toBeNull()
    expect(chartQueryOf({ ...promCall(), args: undefined })).toBeNull()
    expect(chartQueryOf({ ...promCall(), args: { promql: 7 } })).toBeNull()
    expect(chartQueryOf(promCall({ promql: '' }, chart({ promql: '' })))).toBeNull()
    expect(chartQueryOf({ function: 'prometheus_query', args: { promql: 'up' } })).toBeNull()
  })

  it('has none without the window it ran over', () => {
    expect(chartQueryOf(promCall({}, chart({ start: undefined })))).toBeNull()
    expect(chartQueryOf(promCall({}, chart({ end: 'not a time' })))).toBeNull()
    expect(chartQueryOf(promCall({}, chart({ end: START })))).toBeNull()
    expect(chartQueryOf(null)).toBeNull()
    expect(chartQueryOf('prometheus_query')).toBeNull()
  })
})

describe('the charts with their calls', () => {
  it('are the charts chartsOf gives, each beside the call it came with', () => {
    const memory = promCall({}, chart({ title: 'Memory', promql: 'sum(container_memory_working_set_bytes)' }))
    const redo = promCall({}, chart({ title: 'Memory', promql: 'sum by (pod) (container_memory_working_set_bytes)' }))
    const logs = { function: 'loki_query', args: { logql: 'x' }, chart: chart({ title: 'Errors', promql: 'x' }) }
    const calls = [memory, { function: 'issues' }, null, logs, { chart: { series: [] } }, redo]
    expect(chartCallsOf(calls).map((c) => c.call)).toEqual([logs, redo])
    expect(chartCallsOf(calls).map((c) => c.chart)).toEqual(chartsOf(calls))
    expect(chartCallsOf(calls).map((c) => chartQueryOf(c.call)?.expr ?? null)).toEqual([null, 'sum by (pod) (container_memory_working_set_bytes)'])
    expect(chartCallsOf(undefined)).toEqual([])
  })
})
