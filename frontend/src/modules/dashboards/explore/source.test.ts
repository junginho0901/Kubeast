import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn(), labels: vi.fn(), metrics: vi.fn(), logql: vi.fn(), logLabels: vi.fn() }))
const traces = vi.hoisted(() => ({ tags: vi.fn() }))
vi.mock('../api', () => ({ queryApi: api, traceApi: traces, QUERY_BASE: '/obs', dashboardsApi: {} }))

import '../strings'
import { contextAt, type CompletionContext, type QueryStore } from './completion'
import { METRIC_NAMES_MAX, completionSource } from './source'

// Where the suggestions come from: the same query routes as the panels (api.ts), asked for names only — the metric a
// selector starts with, a label, the letters of a word — never a selector the person wrote, and never a query.

// a range that ends now, as the screens' default does
const TO = Date.now()
const FROM = TO - 3_600_000
const source = (store: QueryStore = 'prometheus') => completionSource({ store, cluster: 'kind-a', fromMs: FROM, toMs: TO, read: (_key, read) => read() })
const ctxOf = (store: QueryStore, marked: string) => {
  const caret = marked.indexOf('|')
  return contextAt(store, marked.slice(0, caret) + marked.slice(caret + 1), caret) as CompletionContext
}
const labels = (items: { label: string }[]) => items.map((s) => s.label)

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset()
})

describe('the names a store holds for the AI help', () => {
  it('are a metric store\'s label names on the metrics asked, in one read, and a failed read is said', async () => {
    api.labels.mockResolvedValue({ available: true, names: ['job'], truncated: true })
    const read = source('prometheus').seriesLabels
    expect(await read?.(['up', 'node_load1'])).toEqual({ names: ['job'], truncated: true })
    expect(api.labels).toHaveBeenCalledTimes(1)
    expect(api.labels.mock.calls[0][1]).toMatchObject({ selector: '{__name__=~"up|node_load1"}' })
    api.labels.mockRejectedValue(new Error('refused'))
    expect(await read?.('x_total')).toMatchObject({ names: [], failed: 'refused' })
    expect(source('loki').seriesLabels).toBeUndefined()
  })

  it('are a log store\'s labels, a trace store\'s resource and span attributes, and none of a metric store', async () => {
    api.logLabels.mockResolvedValue({ values: ['k8s_namespace_name', 'app'] })
    for (const store of ['loki', 'victorialogs'] as const) expect(await source(store).attributeNames?.()).toEqual(['k8s_namespace_name', 'app'])
    expect(source('prometheus').attributeNames).toBeUndefined()
    expect(api.logLabels.mock.calls.every(([, opts]) => !opts.label), 'names only, no value').toBe(true)
  })

  it('are read from the default trace store with their scope, fail when none can be read, and from a named one the same way', async () => {
    traces.tags.mockImplementation(async (_cluster: string, opts: { scope: 'resource' | 'span' }) => ({ scopes: { [opts.scope]: opts.scope === 'resource' ? ['service.name'] : ['http.route'] } }))
    expect(await source('tempo').attributeNames?.()).toEqual(['resource.service.name', 'span.http.route'])
    traces.tags.mockRejectedValue(new Error('refused'))
    await expect(source('tempo').attributeNames?.()).rejects.toThrow('refused')
    const named = completionSource({ store: 'tempo', cluster: 'kind-a', source: 'other', fromMs: FROM, toMs: TO, read: (_key, read) => read() })
    traces.tags.mockResolvedValue({ scopes: {} })
    expect(await named.attributeNames?.()).toEqual([])
    expect(traces.tags.mock.calls.at(-1)?.[1].source).toBe('other')
  })
})

describe('the suggestions of a word', () => {
  it('asks the metric names holding the word, with their type, beside the functions that fit', async () => {
    api.metrics.mockResolvedValue({ available: true, metrics: [{ name: 'http_requests_total', type: 'counter' }, { name: 'go_http_requests' }], truncated: false })
    const out = await source().suggest(ctxOf('prometheus', 'sum(rate(http|'))
    expect(api.metrics.mock.calls).toEqual([['kind-a', 'http', undefined, METRIC_NAMES_MAX]])
    expect(out.items.map((s) => [s.kind, s.label, s.detail])).toEqual([
      ['metric', 'http_requests_total', 'counter'],
      ['metric', 'go_http_requests', undefined],
    ])
  })

  it('says a metric whose targets report different types differs, and names no one type', async () => {
    api.metrics.mockResolvedValue({ available: true, metrics: [{ name: 'http_requests_total', type: 'counter', types_differ: true }], truncated: false })
    const out = await source().suggest(ctxOf('prometheus', 'sum(rate(http|'))
    expect(out.items.map((s) => s.detail)).toEqual(['Type differs between targets'])
  })

  it('filters a longer word from a shorter one whole answer, and asks again only past a cut one', async () => {
    api.metrics.mockResolvedValueOnce({ available: true, metrics: ['node_load1', 'node_load5', 'up'], truncated: false })
    const s = source()
    await s.suggest(ctxOf('prometheus', 'no|'))
    const out = await s.suggest(ctxOf('prometheus', 'node_load5|'))
    expect(api.metrics).toHaveBeenCalledTimes(1)
    expect(labels(out.items)).toEqual(['node_load5'])

    api.metrics.mockResolvedValueOnce({ available: true, metrics: ['a_one'], truncated: true }).mockResolvedValueOnce({ available: true, metrics: ['a_one_more'], truncated: false })
    const cut = source()
    expect((await cut.suggest(ctxOf('prometheus', 'a|'))).truncated).toBe(true)
    await cut.suggest(ctxOf('prometheus', 'a_o|'))
    expect(api.metrics.mock.calls.slice(1).map((c) => c[1])).toEqual(['a', 'a_o'])
  })

  it('gives the language alone where the cluster has no Prometheus, and says why the names were not read', async () => {
    api.metrics.mockResolvedValueOnce({ available: false })
    expect(labels((await source().suggest(ctxOf('prometheus', 'rat|'))).items)).toEqual(['rate', 'irate'])
    api.metrics.mockRejectedValueOnce({ response: { status: 403, data: { detail: 'You do not hold resource.prometheus.read' } } })
    const failed = await source().suggest(ctxOf('prometheus', 'sum|'))
    expect(failed.failed).toBe('You do not hold resource.prometheus.read')
    expect(labels(failed.items)).toEqual(['sum', 'sum_over_time', 'histogram_sum'])
  })
})

describe('the suggestions in a selector', () => {
  it('asks the label names of the metric by its name alone, and of none for a selector of no metric', async () => {
    api.labels.mockResolvedValue({ available: true, names: ['code', 'job', 'namespace'] })
    expect(labels((await source().suggest(ctxOf('prometheus', 'http_requests_total{code="200", j|'))).items)).toEqual(['job'])
    expect(api.labels.mock.calls[0]).toEqual(['kind-a', { selector: 'http_requests_total', since: '3600s' }])
    await source().suggest(ctxOf('prometheus', '{|'))
    expect(api.labels.mock.calls[1]).toEqual(['kind-a', { selector: undefined, since: '3600s' }])
    await source().suggest(ctxOf('prometheus', 'sum by (|'))
    expect(api.labels.mock.calls[2]).toEqual(['kind-a', { selector: undefined, since: '3600s' }])
  })

  it('asks a label values by the label and the metric name, never the rest of what was written', async () => {
    api.labels.mockResolvedValue({ available: true, values: ['api', 'web', 'worker'] })
    const out = await source().suggest(ctxOf('prometheus', 'up{namespace=~"b.*", job!="x", pod!~"y", job="w|'))
    expect(labels(out.items)).toEqual(['web', 'worker'])
    expect(api.labels.mock.calls).toEqual([['kind-a', { label: 'job', selector: 'up', since: '3600s' }]])
    const sent = JSON.stringify(api.labels.mock.calls)
    expect(sent).not.toContain('namespace')
    expect(sent).not.toContain('b.*')
  })

  it('asks a range that ended before now by its start and end, and again as such for another one', async () => {
    api.labels.mockResolvedValue({ available: true, names: ['job'], values: ['api'] })
    const keys: unknown[][] = []
    for (const from of [Date.UTC(2026, 0, 1, 0, 0, 30), Date.UTC(2026, 0, 2, 0, 0, 30)]) {
      const past = completionSource({ store: 'prometheus', cluster: 'kind-a', fromMs: from, toMs: from + 3_600_000, read: (key, read) => { keys.push(key); return read() } })
      await past.suggest(ctxOf('prometheus', 'up{|'))
      await past.suggest(ctxOf('prometheus', 'up{job="|'))
    }
    const first = { start: Date.UTC(2026, 0, 1) / 1000, end: Date.UTC(2026, 0, 1, 1, 1) / 1000 }
    expect(api.labels.mock.calls[0]).toEqual(['kind-a', { selector: 'up', ...first }])
    expect(api.labels.mock.calls[1]).toEqual(['kind-a', { label: 'job', selector: 'up', ...first }])
    expect(new Set(keys.map((k) => JSON.stringify(k))).size).toBe(4)
  })

  it("reads LogQL's label names and values from the log store's labels over the range", async () => {
    api.logLabels.mockResolvedValueOnce({ values: ['app', 'namespace'] }).mockResolvedValueOnce({ values: ['web', 'db'] })
    expect(labels((await source('loki').suggest(ctxOf('loki', '{na|'))).items)).toEqual(['namespace'])
    expect(labels((await source('loki').suggest(ctxOf('loki', '{namespace="|'))).items)).toEqual(['web', 'db'])
    const range = { start: new Date(FROM).toISOString(), end: new Date(TO).toISOString() }
    expect(api.logLabels.mock.calls).toEqual([['kind-a', range], ['kind-a', { label: 'namespace', ...range }]])
  })

  it("shows a log label value's line count only where the store's answer gave one for every value", async () => {
    api.logLabels.mockResolvedValueOnce({ values: ['web', 'db'], counts: [12, 3] })
    const withCounts = (await source('victorialogs').suggest(ctxOf('victorialogs', '{k8s.pod.name="|'))).items
    expect(withCounts.map((i) => [i.label, i.detail])).toEqual([['web', '12'], ['db', '3']])
    api.logLabels.mockResolvedValueOnce({ values: ['web', 'db'] })
    const without = (await source('loki').suggest(ctxOf('loki', '{namespace="|'))).items
    expect(without.map((i) => i.detail)).toEqual([undefined, undefined])
  })

  it('reads nothing but those names: no query, no range, no log line', async () => {
    api.metrics.mockResolvedValue({ available: true, metrics: [] })
    api.labels.mockResolvedValue({ available: true, names: [], values: [] })
    api.logLabels.mockResolvedValue({ values: [] })
    const prom = source()
    for (const marked of ['ra|', 'up{|', 'up{a="|', 'rate(up[|', 'sum by (|', 'x{__name__=~"|']) await prom.suggest(ctxOf('prometheus', marked))
    for (const marked of ['{|', '{a="|', '{a="b"} |']) await source('loki').suggest(ctxOf('loki', marked))
    expect([api.range, api.instant, api.logql].map((f) => f.mock.calls.length)).toEqual([0, 0, 0])
    // every selector sent is a metric name or none
    expect(api.labels.mock.calls.map(([, o]) => o.selector).filter((s: string | undefined) => s !== undefined && !/^[A-Za-z_:][A-Za-z0-9_:]*$/.test(s))).toEqual([])
  })
})
