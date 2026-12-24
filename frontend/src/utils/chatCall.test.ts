import { describe, expect, it } from 'vitest'
import { callQueryOf, chartQueryOf, type ChatChartData } from './chatChart'
import { capturedTime, storedValuesOf, STORED_ROWS_MAX } from './chatCall'

// A read of the AI that is no graph (a table of values, log lines, a trace search), and a log or trace graph, as a module
// may keep it: the query, store and window come from the call's own Explore link (the server made it), the values drawn
// come from the call's saved result and nothing else, and a call without a link or a result of the expected shape has none.

const FROM = Date.parse('2026-12-04T00:00:00Z')
const link = (store: string, query: string, kind: string, hours = 1, namespace = '') => ({
  store, query, namespace, cluster: 'kind-a',
  path: `/explore?store=${store}&expr=${encodeURIComponent(query)}&kind=${kind}&from=${FROM}&to=${FROM + hours * 3_600_000}&cluster=kind-a${namespace ? `&namespace=${namespace}` : ''}`,
})
const call = (fn: string, args: Record<string, unknown>, result: unknown, links: unknown[], chart?: unknown) =>
  ({ function: fn, args, result: typeof result === 'string' ? result : JSON.stringify(result), explore_links: links, ...(chart ? { chart } : {}) })

const instant = call('prometheus_query', { promql: 'up' }, { range: false, results: [{ metric: { pod: 'a', __name__: 'up' }, value: 1 }, { metric: { pod: 'b' }, value: 0 }] }, [link('prometheus', 'up', 'timeseries', 0.1)])
const logs = call('loki_query', { logql: '{app="web"}' }, { kind: 'log', lines: [{ ts: '2026-12-04T00:00:01Z', line: 'boom' }, { ts: 'x', line: 'ok' }] }, [link('loki', '{app="web"}', 'logs', 1, 'shop')])
const search = call('traces_search', { traceql: '{ status = error }' }, { traces: [{ traceId: 'ab12', matched: 3, spans: [{ spanId: 's', name: 'SECRET-NAME', attrs: { prompt: 'x' } }] }, { traceId: 'not hex', matched: 1 }] }, [link('tempo', '{ status = error }', 'traces')])

describe('the query of a read that is no prometheus graph', () => {
  it('is a table for an instant value, logs for log lines, a table for a trace search', () => {
    expect(callQueryOf(instant)).toMatchObject({ store: 'prometheus', expr: 'up', kind: 'table', cluster: 'kind-a', range: { from: 'now-6m', to: 'now' } })
    expect(callQueryOf(logs)).toMatchObject({ store: 'loki', kind: 'logs', namespace: 'shop', range: { from: 'now-1h', to: 'now' } })
    expect(callQueryOf(search)).toMatchObject({ store: 'tempo', kind: 'table' })
  })
  it('keeps a fixed window as the times it ran over', () => {
    const fixed = call('loki_query', { logql: 'x', since_time: '2026-12-04T00:00:00Z', until_time: '2026-12-04T01:00:00Z' }, { kind: 'log', lines: [] }, [link('loki', 'x', 'logs')])
    expect(callQueryOf(fixed)?.range).toEqual({ from: '2026-12-04T00:00:00.000Z', to: '2026-12-04T01:00:00.000Z' })
  })
  it('is none without a link of the call, for an address that is not Explore, or for another tool', () => {
    expect(callQueryOf({ ...instant, explore_links: [] })).toBeNull()
    expect(callQueryOf({ ...instant, explore_links: [{ store: 'prometheus', query: 'up', path: 'https://evil.example/explore?from=1&to=2&cluster=c' }] })).toBeNull()
    expect(callQueryOf({ ...instant, function: 'k8s_get_resources' })).toBeNull()
  })
  it('makes a log metric and a trace metrics graph a query too, and leaves a log graph with no link as it was', () => {
    const c = { title: 'Errors', unit: '', promql: 'rate({a="b"}[5m])', series: [{ label: 'x', points: [[1, 2]] }], start: '2026-12-04T00:00:00Z', end: '2026-12-04T01:00:00Z' } as unknown as ChatChartData
    const lokiMetric = call('loki_query', { logql: c.promql, chart: true }, { kind: 'metric' }, [link('loki', c.promql, 'timeseries')], c)
    expect(chartQueryOf(lokiMetric)).toMatchObject({ store: 'loki', kind: 'timeseries', title: 'Errors' })
    expect(chartQueryOf({ ...lokiMetric, explore_links: undefined })).toBeNull()
  })
})

describe('the values a saved read is drawn from', () => {
  it('are the rows of the saved result, never anything else', () => {
    expect(storedValuesOf(instant, callQueryOf(instant)!)).toEqual({ kind: 'table', head: ['series', 'value'], rows: [['pod=a', '1'], ['pod=b', '0']], more: 0 })
    expect(storedValuesOf(logs, callQueryOf(logs)!)).toMatchObject({ kind: 'logs', lines: [{ time: '2026-12-04T00:00:01Z', line: 'boom' }, { time: 'x', line: 'ok' }] })
  })
  it('of a trace are its ID, matched spans and duration, with no span name or attribute', () => {
    const v = storedValuesOf(search, callQueryOf(search)!)
    expect(v).toEqual({ kind: 'traces', traces: [{ id: 'ab12', spans: '3', ms: '' }], more: 0 })
    expect(JSON.stringify(v)).not.toContain('SECRET')
  })
  it('are none for a result that is not shaped as expected, and are cut at the row limit', () => {
    expect(storedValuesOf({ ...instant, result: 'not json' }, callQueryOf(instant)!)).toBeNull()
    expect(storedValuesOf({ ...logs, result: JSON.stringify({ lines: [] }) }, callQueryOf(logs)!)).toBeNull()
    const many = { ...logs, result: JSON.stringify({ lines: Array.from({ length: STORED_ROWS_MAX + 5 }, (_, i) => ({ ts: String(i), line: 'l' })) }) }
    expect(storedValuesOf(many, callQueryOf(many)!)).toMatchObject({ more: 5 })
  })
})

describe('the capture time', () => {
  it('is the message time in the viewer zone, and empty for no time', () => {
    expect(capturedTime('2026-12-04T00:00:00Z')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(capturedTime(undefined)).toBe('')
    expect(capturedTime('nope')).toBe('')
  })
})
