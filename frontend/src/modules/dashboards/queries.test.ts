import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  range: vi.fn(),
  instant: vi.fn(),
  labels: vi.fn(),
  metrics: vi.fn(),
  logql: vi.fn(),
  logMetric: vi.fn(),
}))
vi.mock('./api', () => ({ queryApi: api, QUERY_BASE: '/obs', dashboardsApi: {} }))

import { CONCURRENT_QUERIES, SERIES_MAX, alignFrames, limiter, makeVariableFetcher, readLabelNames, panelRequests, requestKey, runRequest, warningsOf, type PanelContext } from './queries'
import type { Panel } from './model'
import { clearHeldReads } from './incremental'
import type { ScopeVariable } from './variables'

// A panel's queries as they go out (the module's /obs/prometheus and logsearch routes; the same query asked once; at
// most six on their way) and their answers as frames.

const TO = Date.UTC(2026, 11, 3, 6, 0, 0)
const ctx = (over: Partial<PanelContext> = {}): PanelContext => ({
  cluster: 'kind-a',
  fromMs: TO - 6 * 3_600_000,
  toMs: TO,
  widthPx: 720,
  scope: { variables: [{ name: 'ns', kind: 'query', value: ['web'], text: ['web'], options: ['web', 'db'] }], fromMs: TO - 6 * 3_600_000, toMs: TO },
  utcOffsetSec: 0,
  ...over,
})

const panel = (queries: Panel['queries'], kind = 'timeseries'): Panel => ({ kind, title: 'p', queries })

beforeEach(() => {
  clearHeldReads()
  for (const f of Object.values(api)) f.mockReset()
})

describe('panelRequests', () => {
  it("writes a filter on namespace into a Loki query with the cluster's log label name", () => {
    const adhoc = [{ key: 'namespace', operator: '=', value: 'apps' }]
    const read = (over: Partial<PanelContext>) => panelRequests(panel([{ refId: 'A', store: 'loki', expr: '{app="a"}' }], 'logs'), ctx({ adhoc, ...over }))[0]
    expect(JSON.stringify(read({}))).toContain('namespace=\\"apps')
    expect(JSON.stringify(read({ logNames: { namespace: 'k8s_namespace_name', pod: 'k8s_pod_name', container: 'k8s_container_name' } }))).toContain('k8s_namespace_name=\\"apps')
  })

  it("writes the variables and the built-ins in and works the step and aligned range out as Grafana's data source does", () => {
    const [r] = panelRequests(panel([{ refId: 'A', expr: 'sum(rate(http_requests_total{namespace="$ns"}[$__rate_interval]))', legend: '{{code}}' }]), ctx())
    // 6 h over 720 px: 30 s, rounded; the rate interval is 30 s + 15 s, at least 4 × 15 s
    expect(r).toEqual({
      kind: 'prometheus', refId: 'A', cluster: 'kind-a', instant: false, legend: '{{code}}', interval: '30s',
      expr: 'sum(rate(http_requests_total{namespace="web"}[1m0s]))',
      start: (TO - 6 * 3_600_000) / 1000, end: TO / 1000, step: 30,
    })
  })

  it('sends no query that names a variable whose options could not be read and holds no value', () => {
    // 12-10 demo: the namespace variable's read answered 504, and the panels asked namespace=~"()"
    const unread = { name: 'ns', kind: 'query', multi: true, value: [] as string[], text: [] as string[], options: [] as string[], unread: true }
    const scope = { variables: [unread, { name: 'job', kind: 'custom', value: ['a'], text: ['a'], options: ['a'] }], fromMs: TO - 3_600_000, toMs: TO }
    const out = panelRequests(panel([
      { refId: 'A', expr: 'up{namespace=~"$ns"}' },
      { refId: 'B', expr: 'up{namespace=~"${ns:regex}"}' },
      { refId: 'C', expr: 'up{job="$job"}' },
      { refId: 'D', expr: 'up{namespace=~"$nsother"}' },
    ]), ctx({ scope }))
    expect(out.map((r) => [r.kind, r.kind === 'skipped' ? r.reason : '', r.kind === 'skipped' ? r.variable : ''])).toEqual([
      ['skipped', 'variableUnread', 'ns'], ['skipped', 'variableUnread', 'ns'], ['prometheus', '', ''], ['prometheus', '', ''],
    ])
    // read, even an empty answer, a variable stays a value to write
    const read = panelRequests(panel([{ refId: 'A', expr: 'up{namespace=~"$ns"}' }]), ctx({ scope: { ...scope, variables: [{ ...unread, unread: false }] } }))
    expect(read[0].kind).toBe('prometheus')
  })

  it('says an empty list has nothing to choose, instead of choose above', () => {
    const empty: ScopeVariable = { name: 'ns', kind: 'query', multi: true, value: [], text: [], options: [], unchosen: true }
    const scope = { variables: [empty], fromMs: TO - 3_600_000, toMs: TO }
    const reasonOf = (s: typeof scope) => {
      const r = panelRequests(panel([{ refId: 'A', expr: 'up{namespace=~"$ns"}' }]), ctx({ scope: s }))[0]
      return r.kind === 'skipped' ? r.reason : r.kind
    }
    expect(reasonOf(scope)).toBe('variableNoOptions')
    expect(reasonOf({ ...scope, variables: [{ ...empty, free: true }] })).toBe('variableUnchosen')
    expect(reasonOf({ ...scope, variables: [{ ...empty, options: ['a'] }] })).toBe('variableUnchosen')
  })

  it('sends no query that names a required variable with nothing chosen', () => {
    const unchosen = { name: 'ns', kind: 'query', multi: true, value: [] as string[], text: [] as string[], options: ['a'], unchosen: true }
    const scope = { variables: [unchosen], fromMs: TO - 3_600_000, toMs: TO }
    const out = panelRequests(panel([{ refId: 'A', expr: 'up{namespace=~"$ns"}' }, { refId: 'B', expr: 'up' }]), ctx({ scope }))
    expect(out.map((r) => [r.kind, r.kind === 'skipped' ? r.reason : '', r.kind === 'skipped' ? r.variable : ''])).toEqual([['skipped', 'variableUnchosen', 'ns'], ['prometheus', '', '']])
    expect(panelRequests(panel([{ refId: 'A', expr: 'up{namespace=~"$ns"}' }]), ctx({ scope: { ...scope, variables: [{ ...unchosen, unchosen: false, value: ['a'] }] } }))[0].kind).toBe('prometheus')
  })

  it('asks an instant query at the end of the range, and sends nothing for a hidden or empty query', () => {
    const out = panelRequests(panel([
      { refId: 'A', expr: 'up', instant: true },
      { refId: 'B', expr: 'up', hide: true },
      { refId: 'C', expr: '  ' },
    ], 'stat'), ctx())
    expect(out.map((r) => [r.kind, r.refId, 'start' in r ? r.start === r.end : null])).toEqual([['prometheus', 'A', true], ['skipped', 'C', null]])
  })

  it('reads LogQL in a logs panel, and says which queries are not drawn yet', () => {
    const logs = panelRequests(panel([{ refId: 'A', store: 'loki', expr: '{namespace="$ns"} |= "error"' }], 'logs'), ctx())
    expect(logs).toEqual([{ kind: 'logs', refId: 'A', cluster: 'kind-a', expr: '{namespace="web"} |= "error"', start: new Date(TO - 6 * 3_600_000).toISOString(), end: new Date(TO).toISOString(), limit: 1000 }])
    const other = panelRequests(panel([{ refId: 'A', store: 'loki', expr: '{a="b"}' }, { refId: 'B', store: 'alertmanager', expr: 'x' }]), ctx())
    expect(other.map((r) => [r.kind, r.kind === 'skipped' ? r.reason : ''])).toEqual([['skipped', 'logQuery'], ['skipped', 'store']])
    const inLogs = panelRequests(panel([{ refId: 'A', store: 'loki', expr: 'rate({a="b"}[1m])' }], 'logs'), ctx())
    expect(inLogs.map((r) => [r.kind, r.kind === 'skipped' ? r.reason : ''])).toEqual([['skipped', 'logqlMetric']])
  })

  it('gives two panels asking the same thing one key, so they share one read', () => {
    const a = panelRequests(panel([{ refId: 'A', expr: 'up' }]), ctx())[0]
    const b = panelRequests({ ...panel([{ refId: 'Z', expr: 'up' }]), title: 'other' }, ctx())[0]
    const narrow = panelRequests(panel([{ refId: 'A', expr: 'up' }]), ctx({ widthPx: 200 }))[0]
    expect(requestKey(a)).toEqual(requestKey(b))
    expect(requestKey(a)).not.toEqual(requestKey(narrow))
  })
})

describe('running them', () => {
  it('runs at most six at once, the rest in the order they came', async () => {
    const run = limiter(CONCURRENT_QUERIES)
    const releases: (() => void)[] = []
    const order: number[] = []
    let most = 0
    const tasks = Array.from({ length: 10 }, (_, i) => run.run(() => new Promise<void>((resolve) => {
      order.push(i)
      most = Math.max(most, run.running)
      releases.push(resolve)
    })))
    await Promise.resolve()
    expect([run.running, run.waiting]).toEqual([6, 4])
    while (releases.length) {
      releases.shift()?.()
      await new Promise((r) => setTimeout(r, 0))
    }
    await Promise.all(tasks)
    expect([most, order]).toEqual([6, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]])
  })

  it('reads a range answer as frames named by the legend, cut at the series a panel draws', async () => {
    api.range.mockResolvedValue({
      available: true,
      results: Array.from({ length: SERIES_MAX + 3 }, (_, i) => ({ metric: { __name__: 'up', pod: `p${i}` }, points: [{ t: 10, v: i }, { t: 20, v: i + 1 }] })),
    })
    const r = panelRequests(panel([{ refId: 'A', expr: 'up', legend: '{{pod}}' }]), ctx())[0]
    const out = await runRequest(r)
    expect([out.frames.length, out.moreSeries, out.frames[1]]).toEqual([SERIES_MAX, 3, { refId: 'A', name: 'p1', labels: { __name__: 'up', pod: 'p1' }, times: [10, 20], values: [1, 2], step: 30, end: 1796277600 }])
    expect(api.range.mock.calls[0].slice(0, 5)).toEqual(['kind-a', 'up', r.kind === 'prometheus' ? r.start : 0, r.kind === 'prometheus' ? r.end : 0, 30])
    api.range.mockResolvedValue({ available: false, results: [] })
    expect((await runRequest(r)).unavailable).toBe(true)
  })

  it('asks a busy server once more after its Retry-After, and then lets the failure stand', async () => {
    const [r] = panelRequests(panel([{ refId: 'A', expr: 'up' }]), ctx())
    const busy = { response: { status: 503, headers: { 'retry-after': '0' } } }
    api.range.mockRejectedValueOnce(busy).mockResolvedValue({ available: true, results: [] })
    await expect(runRequest(r)).resolves.toMatchObject({ moreSeries: 0 })
    expect(api.range).toHaveBeenCalledTimes(2)
    // the wait is named, so a panel does not count it as time the read took
    clearHeldReads()
    api.range.mockReset().mockRejectedValueOnce({ response: { status: 503, headers: { 'retry-after': '1' } } }).mockResolvedValue({ available: true, results: [] })
    expect((await runRequest(r)).busyWaitMs).toBeGreaterThan(900)
    clearHeldReads()
    api.range.mockReset().mockRejectedValue(busy)
    await expect(runRequest(r)).rejects.toBe(busy)
    expect(api.range).toHaveBeenCalledTimes(2)
    // a 503 that names no wait is a fault at once
    api.range.mockReset().mockRejectedValue({ response: { status: 503, headers: {} } })
    await expect(runRequest(r)).rejects.toBeTruthy()
    expect(api.range).toHaveBeenCalledTimes(1)
  })

  it('keeps the store warnings of each read, once each and at most five', async () => {
    const r = panelRequests(panel([{ refId: 'A', expr: 'up' }]), ctx())[0]
    const series = [{ metric: { pod: 'p' }, points: [{ t: 10, v: 1 }] }]
    api.range.mockResolvedValue({ available: true, results: series, warnings: ['a', 'a', 'b', '', 'c', 'd', 'e', 'f'] })
    expect((await runRequest(r)).warnings).toEqual(['a', 'b', 'c', 'd', 'e'])
    clearHeldReads()
    api.range.mockResolvedValue({ available: true, results: series })
    expect((await runRequest(r)).warnings).toBeUndefined()
    expect(warningsOf(['x', 3, null, 'x'])).toEqual(['x'])
  })

  it("keeps the store's infos apart from its warnings, once each and at most five, of a range and an instant read", async () => {
    const series = [{ metric: { pod: 'p' }, points: [{ t: 10, v: 1 }] }]
    for (const instant of [false, true]) {
      clearHeldReads()
      const r = panelRequests(panel([{ refId: 'A', expr: 'up', instant }]), ctx())[0]
      const read = instant ? api.instant : api.range
      read.mockResolvedValue({ available: true, results: series, infos: ['a', 'a', 'b', '', 'c', 'd', 'e', 'f'] })
      const said = await runRequest(r)
      expect([said.infos, said.warnings]).toEqual([['a', 'b', 'c', 'd', 'e'], undefined])
      clearHeldReads()
      read.mockResolvedValue({ available: true, results: series })
      expect(await runRequest(r)).not.toHaveProperty('infos')
    }
  })

  it('keeps what a log store says of its answer, for lines and for numbers', async () => {
    const read = { refId: 'A', cluster: 'kind-a', expr: '{a="b"}', start: 0, end: 60 }
    api.logql.mockResolvedValue({ lines: [], truncated: false, bytes: 0, warnings: ['part'] })
    const lines = await runRequest({ ...read, kind: 'logs', start: new Date(0).toISOString(), end: new Date(60_000).toISOString(), limit: 10 })
    expect(lines.warnings).toEqual(['part'])
    api.logMetric.mockResolvedValue({ resultType: 'matrix', series: [], warnings: ['part'] })
    expect((await runRequest({ ...read, kind: 'logMetric', instant: false, step: 15 })).warnings).toEqual(['part'])
    api.logMetric.mockResolvedValue({ resultType: 'matrix', series: [] })
    expect((await runRequest({ ...read, kind: 'logMetric', instant: false, step: 15 })).warnings).toBeUndefined()
  })

  it("counts the series the query pool left out (more) with those past the panel's own cut", async () => {
    const r = panelRequests(panel([{ refId: 'A', expr: 'up' }]), ctx())[0]
    const series = (n: number) => Array.from({ length: n }, (_, i) => ({ metric: { pod: `p${i}` }, points: [{ t: 10, v: i }] }))
    api.range.mockResolvedValue({ available: true, results: series(SERIES_MAX), more: 57 })
    expect(await runRequest(r)).toMatchObject({ moreSeries: 57 })
    api.range.mockResolvedValue({ available: true, results: series(SERIES_MAX + 2) })
    expect(await runRequest(r)).toMatchObject({ moreSeries: 2 })
    api.range.mockResolvedValue({ available: true, results: series(3) })
    expect(await runRequest(r)).toMatchObject({ moreSeries: 0 })
  })

  it('puts frames on one time axis, null where a series has no point', () => {
    const out = alignFrames([
      { refId: 'A', name: 'a', labels: {}, times: [10, 30], values: [1, 3] },
      { refId: 'A', name: 'b', labels: {}, times: [20, 30], values: [2, null] },
    ])
    expect(out).toEqual({ times: [10, 20, 30], series: [[1, null, 3], [null, 2, null]] })
  })
})

describe('the options of a query variable', () => {
  it('asks the labels, the metric names or one point at the end of the range, as Grafana\'s variable functions do', async () => {
    api.labels.mockResolvedValue({ available: true, values: ['web', 'db'], names: ['job', 'pod'] })
    api.metrics.mockResolvedValue({ available: true, metrics: ['up', 'node_load1'] })
    api.range.mockResolvedValue({ available: true, results: [{ metric: { __name__: 'kube_pod_info', pod: 'a' }, points: [{ t: 100, v: 1 }] }] })
    const fetch = makeVariableFetcher((_key, read) => read())
    const req = { cluster: 'kind-a', store: 'prometheus', fromMs: 0, toMs: 3_600_000 }
    // a range that ends now
    vi.spyOn(Date, 'now').mockReturnValue(3_600_000)
    expect(await fetch({ ...req, fn: 'label_values', expr: 'up', label: 'namespace' })).toEqual({ values: ['web', 'db'], truncated: false })
    expect(api.labels.mock.calls[0].slice(0, 2)).toEqual(['kind-a', { label: 'namespace', selector: 'up', since: '3600s' }])
    expect(await fetch({ ...req, fn: 'label_names', expr: '' })).toEqual({ values: ['job', 'pod'], truncated: false })
    expect(await fetch({ ...req, fn: 'metrics', expr: 'node_' })).toEqual({ values: ['up', 'node_load1'], truncated: false })
    expect(await fetch({ ...req, fn: 'query_result', expr: 'kube_pod_info' })).toEqual(['kube_pod_info{pod="a"} 1 100000'])
    expect(api.range.mock.calls[0].slice(0, 5)).toEqual(['kind-a', 'kube_pod_info', 3600, 3600, 1])
    api.labels.mockResolvedValue({ available: true, values: ['p1'], truncated: true })
    expect(await fetch({ ...req, fn: 'label_values', expr: 'up', label: 'pod' })).toEqual({ values: ['p1'], truncated: true })
    await expect(fetch({ ...req, store: 'loki', fn: 'logql', expr: '{a="b"}' })).rejects.toThrow('loki')
  })

  it('reads the names of metrics(), which k8s-service answers each with its metadata', async () => {
    api.metrics.mockResolvedValue({ available: true, metrics: [{ name: 'node_load1', type: 'gauge', help: 'load' }, { name: 'up' }] })
    const fetch = makeVariableFetcher((_key, read) => read())
    expect(await fetch({ cluster: 'kind-a', store: 'prometheus', fromMs: 0, toMs: 3_600_000, fn: 'metrics', expr: 'n' })).toEqual({ values: ['node_load1', 'up'], truncated: false })
  })
})

describe('the range a variable is read over', () => {
  it('is the range on screen when it ended before now, and back from now when it ends now', async () => {
    vi.restoreAllMocks()
    api.labels.mockReset()
    api.labels.mockResolvedValue({ available: true, values: ['a'], names: ['job'] })
    const fetch = makeVariableFetcher((_key, read) => read())
    const req = { cluster: 'kind-a', store: 'prometheus', fn: 'label_values' as const, expr: 'up', label: 'pod' }
    const now = Date.now()
    await fetch({ ...req, fromMs: now - 3_600_000, toMs: now })
    expect(api.labels.mock.calls[0][1]).toEqual({ label: 'pod', selector: 'up', since: '3600s' })
    await fetch({ ...req, fromMs: 1_764_140_000_000, toMs: 1_764_143_600_000 })
    expect(api.labels.mock.calls[1][1]).toEqual({ label: 'pod', selector: 'up', start: 1_764_139_980, end: 1_764_143_640 })
    await readLabelNames('kind-a', { fromMs: 1_764_140_000_000, toMs: 1_764_143_600_000 }, new AbortController().signal)
    expect(api.labels.mock.calls[2][1]).toEqual({ start: 1_764_139_980, end: 1_764_143_640 })
  })
})
