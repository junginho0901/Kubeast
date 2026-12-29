import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn(), labels: vi.fn(), metrics: vi.fn(), logql: vi.fn(), logLabels: vi.fn() }))
const traces = vi.hoisted(() => ({ tags: vi.fn() }))
vi.mock('../api', () => ({ queryApi: api, traceApi: traces, QUERY_BASE: '/obs', dashboardsApi: {} }))

import { builderSource } from '../edit/builder/source'
import type { QueryStore } from './completion'
import { attributeNamesFor } from './exploreAi'
import { findMetricNames, pickAttributeNames, type ReadNames } from './metricChips'
import { completionSource, metricNamesOfCache } from './source'

// The names the AI help is told of: read from the store the query names, with what was not read said so.

const FROM = Date.UTC(2026, 11, 4)
const source = (store: QueryStore, name?: string) => completionSource({ store, cluster: 'c1', source: name, fromMs: FROM, toMs: FROM + 3_600_000, read: (_key, read) => read() })

beforeEach(() => {
  for (const f of [...Object.values(api), traces.tags]) f.mockReset()
})

describe('a trace store registered by name', () => {
  it('is asked for its own attribute names and values', async () => {
    traces.tags.mockImplementation(async (_c: string, o: { scope?: string }) => (o.scope ? { scopes: { [o.scope]: [`a.${o.scope}`] } } : { values: ['v1'] }))
    const s = source('tempo', 'second')
    expect(await s.attributeNames?.()).toEqual(['resource.a.resource', 'span.a.span'])
    expect(await s.traceNames?.tagValues('resource.a.resource')).toEqual({ names: ['v1'] })
    expect(traces.tags.mock.calls.map((c) => c[1].source)).toEqual(['second', 'second', 'second'])
  })

  it('leaves source out for the default store', async () => {
    traces.tags.mockResolvedValue({ scopes: {} })
    await source('tempo').attributeNames?.()
    expect(traces.tags.mock.calls.map((c) => c[1].source)).toEqual([undefined, undefined])
  })
})

describe('the attribute read', () => {
  it('gives the names it read and why the rest were not', async () => {
    traces.tags.mockImplementation(async (_c: string, o: { scope: string }) => {
      if (o.scope === 'span') throw new Error('too slow')
      return { scopes: { resource: ['zone'] }, truncated: true }
    })
    expect(await source('tempo').attributeRead?.()).toEqual({ names: ['resource.zone'], failed: 'too slow', truncated: true })
    expect(await source('tempo').attributeNames?.()).toEqual(['resource.zone'])
  })

  it('says a log store refused, and whether its list was cut', async () => {
    api.logLabels.mockRejectedValueOnce(new Error('refused'))
    expect(await source('loki').attributeRead?.()).toEqual({ names: [], failed: 'refused', truncated: false })
    api.logLabels.mockResolvedValueOnce({ values: ['zone'], truncated: true })
    expect(await source('victorialogs').attributeRead?.()).toEqual({ names: ['zone'], truncated: true })
  })
})

describe('the metric names of a source', () => {
  it('are every name read, past the fifty a suggestion list shows', async () => {
    api.metrics.mockResolvedValue({ available: true, metrics: Array.from({ length: 120 }, (_, i) => `m_${i}`), truncated: true })
    const got = await source('prometheus').metricNames?.('')
    expect(got?.names).toHaveLength(120)
    expect(got?.truncated).toBe(true)
  })

  it('say why they were not read', async () => {
    api.metrics.mockRejectedValue(new Error('refused'))
    expect(await source('prometheus').metricNames?.('up')).toEqual({ names: [], truncated: false, failed: 'refused' })
  })
})

// a store that answers like the server: the names holding the word, sorted, cut at 200
function store(all: string[], failing: string[] = []) {
  const asked: string[] = []
  const read: ReadNames = async (word) => {
    asked.push(word)
    if (failing.includes(word)) return { names: [], truncated: false, failed: 'refused' }
    const hit = all.filter((n) => n.includes(word)).sort()
    return { names: hit.slice(0, 200), truncated: hit.length > 200 }
  }
  return { read, asked }
}
const MANY = Array.from({ length: 250 }, (_, i) => `aaa_service_metric_${i}`)

describe('the names found for a question', () => {
  it('does not search by a word of a namespace or cluster name the person wrote', async () => {
    const s = store([...MANY, 'kube_deployment_status_replicas'])
    const got = await findMetricNames(s.read, 'deployment of user-service의 in prod-east', { namespaces: ['user-service', 'user'], clusters: ['prod-east'] })
    // and the namespace the question names has its own names read once more, the list being cut
    expect(s.asked).toEqual(['deployment', 'user_service', ''])
    expect(got.words).toEqual(['deployment', 'user_service'])
    // the other names of that read fill the room left, after the ones the words and the namespace give
    expect(got.names[0]).toBe('kube_deployment_status_replicas')
    expect(got.names).toHaveLength(200)
  })

  it('keeps a word that only sits inside a longer name of the list, and a name the list does not have', async () => {
    const s = store(['x_service_total'])
    await findMetricNames(s.read, 'service errors in shop-service', { namespaces: ['my-service-2', 'service-a'] })
    // one word of names found: the next word is read too
    expect(s.asked).toEqual(['service', 'error', 'shop'])
  })

  it('stops once two words of a question are words of metric names', async () => {
    const s = store(['restart_total', 'memory_bytes', 'disk_bytes'])
    const got = await findMetricNames(s.read, 'restart memory disk')
    // searched without the y, so that `memories` would be found too
    expect(s.asked).toEqual(['restart', 'memor'])
    expect(got.names).toEqual(['restart_total', 'memory_bytes'])
    expect(got.cut).toBe(true)
  })

  it('reads every name when no word is known, and says whether that list was whole', async () => {
    const whole = store(['up', 'go_goroutines'])
    expect(await findMetricNames(whole.read, '지금 얼마나 바쁜가')).toEqual({ names: ['go_goroutines', 'up'], cut: false, words: [] })
    expect(whole.asked).toEqual([''])
    const cut = await findMetricNames(store(MANY).read, '지금 얼마나 바쁜가')
    expect(cut.names).toHaveLength(200)
    expect(cut.cut).toBe(true)
  })

  it('reads a broad word once when it is all there is and the whole list is cut', async () => {
    const s = store([...MANY, 'zz_node_load'])
    const got = await findMetricNames(s.read, 'node')
    expect(s.asked).toEqual(['', 'node'])
    expect(got.names[0]).toBe('zz_node_load')
    const small = store(['zz_node_load'])
    await findMetricNames(small.read, 'node')
    expect(small.asked).toEqual([''])
  })

  it('returns the failure of one read beside the names of the other', async () => {
    const got = await findMetricNames(store(['memory_bytes'], ['restart']).read, 'restart memory')
    expect(got).toEqual({ names: ['memory_bytes'], cut: true, failed: 'refused', words: ['restart', 'memory'] })
  })

  it('takes a whole cache as a whole list', async () => {
    const got = await findMetricNames(store(['restart_total']).read, 'restart', { cached: { names: ['restart_total', 'up'], complete: true } })
    expect(got).toEqual({ names: ['restart_total', 'up'], cut: false, words: ['restart'] })
  })
})

describe('the reads of a question', () => {
  const NAMES = ['container_cpu_usage_seconds_total', 'node_memory_MemAvailable_bytes', 'redis_connected_clients', 'argocd_app_info', 'seen_total', 'all_total']

  it('go past words no metric name holds, two at a time, five at most', async () => {
    const s = store(NAMES)
    const got = await findMetricNames(s.read, 'alpha bravo cpu usage')
    expect(s.asked).toEqual(['alpha', 'bravo', 'cpu', 'usage'])
    expect(got.names).toEqual(['container_cpu_usage_seconds_total'])
    const none = store(NAMES)
    await findMetricNames(none.read, 'alpha bravo charlie delta echo foxtrot')
    expect(none.asked).toEqual(['alpha', 'bravo', 'charlie', 'delta', ''])
  })

  it('do not stop at letters inside another word of a name', async () => {
    const s = store(NAMES.concat('overused_clients', 'misseen_total'))
    await findMetricNames(s.read, 'use isse cpu')
    expect(s.asked).toEqual(['use', 'isse', 'cpu'])
  })

  it('read a word that is also a namespace name after the others', async () => {
    const s = store(NAMES)
    const got = await findMetricNames(s.read, 'redis 연결 상태', { namespaces: ['redis', 'argocd'] })
    expect(s.asked).toEqual(['redis', ''])
    expect(got.names[0]).toBe('redis_connected_clients')
    const both = store(NAMES)
    await findMetricNames(both.read, 'argocd memory', { namespaces: ['argocd'] })
    expect(both.asked).toEqual(['memor', 'argocd', ''])
  })

  it('leave no word\'s names out of a cut for another word\'s', async () => {
    const s = store([...Array.from({ length: 300 }, (_, i) => `aaa_usage_${i}`), ...Array.from({ length: 300 }, (_, i) => `zzz_cpu_${i}`)])
    const got = await findMetricNames(s.read, 'usage cpu')
    expect(got.names.filter((n) => n.startsWith('zzz_')).length).toBe(100)
  })

  it('come from the whole cache alone for a word no name holds', async () => {
    const s = store([])
    const got = await findMetricNames(s.read, 'please cpu', { cached: { names: ['container_cpu_usage_seconds_total'], complete: true } })
    expect(s.asked).toEqual(['cpu'])
    expect(got.cut).toBe(false)
  })

  it('give the type and unit of the names they know them of', async () => {
    const read: ReadNames = async () => ({ names: ['cpu_seconds_total', 'cpu_count'], info: [{ name: 'cpu_seconds_total', type: 'counter', unit: 'seconds' }] })
    expect((await findMetricNames(read, 'cpu')).info).toEqual([{ name: 'cpu_seconds_total', type: 'counter', unit: 'seconds' }])
    api.metrics.mockResolvedValue({ available: true, metrics: [{ name: 'cpu_seconds_total', type: 'counter', help: 'h', unit: 'seconds' }, { name: 'up' }] })
    expect((await source('prometheus').metricNames?.(''))?.info).toEqual([{ name: 'cpu_seconds_total', type: 'counter', help: 'h', unit: 'seconds' }])
  })

  it('stop at a cluster with no store, which is said apart from a read that failed', async () => {
    api.metrics.mockResolvedValue({ available: false })
    const s = source('prometheus')
    expect(await s.metricNames?.('cpu')).toEqual({ names: [], truncated: false, missing: true })
    const got = await findMetricNames(s.metricNames!, 'alpha bravo cpu usage')
    expect(got.missing).toBe(true)
    expect(got.words).toEqual(['alpha', 'bravo'])
    api.logLabels.mockRejectedValue(Object.assign(new Error('x'), { response: { status: 404, data: { detail: 'log search is not configured for this cluster' } } }))
    expect(await source('loki').attributeRead?.()).toMatchObject({ names: [], missing: true })
    api.logLabels.mockRejectedValue(new Error('refused'))
    expect((await source('loki').attributeRead?.())?.missing).toBeUndefined()
    traces.tags.mockRejectedValue(Object.assign(new Error('x'), { response: { status: 404, data: { detail: 'trace store is not configured for this cluster' } } }))
    expect(await source('tempo').attributeRead?.()).toMatchObject({ names: [], missing: true })
  })

  it('say the list is a part when one of its two reads failed', async () => {
    traces.tags.mockImplementation(async (_c: string, o: { scope?: string }) => {
      if (o.scope === 'resource') throw new Error('timeout')
      return { scopes: { span: ['http.route'] }, truncated: false }
    })
    expect(await attributeNamesFor(source('tempo'), 'route')).toMatchObject({ names: ['span.http.route'], failed: 'timeout', cut: true })
  })

  it('say that a Jaeger store\'s fixed list is not every attribute', async () => {
    traces.tags.mockImplementation(async (_c: string, o: { fixed?: boolean }) => ({ scopes: { resource: ['service.name'] }, truncated: false, ...(o.fixed ? { fixed_list: true } : {}) }))
    expect(await source('tempo').attributeRead?.()).toMatchObject({ fixed: true, truncated: true })
    expect(await source('tempo').traceNames?.tagNames('resource')).toMatchObject({ fixed: true, truncated: false })
  })
})

describe('a metric store that answered with a part of its data', () => {
  it('has not given the whole list', async () => {
    api.metrics.mockResolvedValue({ available: true, metrics: ['up'], truncated: false, warnings: ['partial'] })
    expect((await findMetricNames(source('prometheus').metricNames!, 'filesystem free')).cut).toBe(true)
    const entry = (v: object) => [[['dashboards', 'explore', 'metrics', 'c', '', '', 'kept'], { value: { available: true, metrics: ['up'], ...v } }]] as const
    expect(metricNamesOfCache(entry({ warnings: ['partial'] }))?.complete).toBe(false)
    expect(metricNamesOfCache(entry({}))?.complete).toBe(true)
  })
})

describe('the builder\'s metric names', () => {
  it('say that the cluster has no metric store, also from the kept answer', async () => {
    const metrics = vi.fn(async () => ({ available: false, metrics: [] }))
    const b = builderSource({ cluster: 'c1', read: (_k, r) => r(), api: { metrics, labels: api.labels } })
    expect(await b.metrics('')).toMatchObject({ items: [], missing: true })
    expect(await b.metrics('cpu')).toMatchObject({ items: [], missing: true })
    expect(metrics).toHaveBeenCalledTimes(1)
  })
})

describe('the window trace attributes are read over', () => {
  it('is the past range looked at, at most the last day of it', async () => {
    traces.tags.mockResolvedValue({ scopes: {} })
    const past = (hours: number) => completionSource({ store: 'tempo', cluster: 'c1', fromMs: FROM, toMs: FROM + hours * 3_600_000, read: (_k, r) => r() })
    vi.useFakeTimers({ now: FROM + 100 * 3_600_000 })
    await past(1).traceNames?.tagNames('span')
    await past(48).traceNames?.tagValues('resource.a')
    await completionSource({ store: 'tempo', cluster: 'c1', fromMs: Date.now() - 3_600_000, toMs: Date.now(), read: (_k, r) => r() }).traceNames?.tagNames('span')
    vi.useRealTimers()
    const sent = traces.tags.mock.calls.map((c) => c[1])
    expect([sent[0].start, sent[0].end, sent[0].since]).toEqual([new Date(FROM).toISOString(), new Date(FROM + 3_600_000).toISOString(), undefined])
    expect(sent[1].start).toBe(new Date(FROM + 24 * 3_600_000).toISOString())
    expect([sent[2].since, sent[2].start]).toEqual(['3600s', undefined])
  })
})

describe('the names a cut always keeps', () => {
  it.each(['app', 'lvl', 'loglevel', 'k8s.app', 'service_name', 'log_level'])('keeps %s', (name) => {
    const names = [...Array.from({ length: 10 }, (_, i) => `other_${i}`), name]
    expect(pickAttributeNames('other', names, 3)).toContain(name)
  })
})

describe('the names of a person who reads some namespaces only', () => {
  it('are said to be of those namespaces also when they come from the cache and nothing is read', async () => {
    const entry = [[['dashboards', 'explore', 'metrics', 'c', '', '', 'kept'], { value: { available: true, metrics: ['shop_orders_total'], truncated: false, namespaces: ['shop'] } }]] as const
    const read = vi.fn(async () => ({ names: [], truncated: false }))
    const found = await findMetricNames(read, 'kafka lag', { cached: metricNamesOfCache(entry) })
    expect(read).not.toHaveBeenCalled()
    expect(found.namespaces).toEqual(['shop'])
  })
})
