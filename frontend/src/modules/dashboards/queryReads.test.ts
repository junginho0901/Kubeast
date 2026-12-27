import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { client } from '@/services/api/client'
import { queryApi, traceApi } from './api'
import { panelRequests, requestKey, runRequest, type PanelContext } from './queries'
import { clearHeldReads } from './incremental'
import { ReadNote } from './PanelFrame'
import { panelState } from './panelState'
import { tableOf } from './panels/table'
import type { PanelRead } from './usePanelResult'
import type { Panel } from './model'
import { addDashboardsStrings } from './strings'

// What a panel's reads send through the API client, as the gateway gets them: the module's query routes under
// /api/v1/obs/ (the twenty-one paths of its chart contract, which the gateway sends to the query pool, or to k8s-service with
// the pool off); the dashboard a log read is made for, which the pool asks dashboards-service about before it takes
// the read from its own log minute and folds its audit rows (no other read names it, and a panel outside a dashboard,
// Explore, names none); and what the panel says of a read past the limit or outside the person's namespaces.

const i18n = i18next.createInstance()
// a range read is held between reads (incremental.ts): each test starts with none
beforeEach(clearHeldReads)
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const CONTRACT = readFileSync(join(process.cwd(), '..', 'helm', 'kubeast', 'files', 'modules', 'dashboards.yaml'), 'utf8')
const ROUTES = [...CONTRACT.matchAll(/^\s+- ([a-z_]+\/[a-z_]+)$/gm)].map((m) => m[1])

const FROM = Date.UTC(2026, 11, 4, 0, 0, 0)
const TO = FROM + 3_600_000
const ctx = (over: Partial<PanelContext> = {}): PanelContext => ({
  cluster: 'kind-a', fromMs: FROM, toMs: TO, widthPx: 600, scope: { variables: [], fromMs: FROM, toMs: TO }, utcOffsetSec: 0, ...over,
})
const logs: Panel = { kind: 'logs', title: 'Errors', queries: [{ refId: 'A', store: 'loki', expr: '{app="web"} |= "error"' }] }
const series: Panel = { kind: 'timeseries', title: 'Up', queries: [{ refId: 'A', expr: 'up' }, { refId: 'B', expr: 'up', instant: true }] }

type Sent = { url: string; params: Record<string, unknown> }

function answering(answer: (url: string) => unknown): Sent[] {
  const sent: Sent[] = []
  client.defaults.adapter = async (config) => {
    sent.push({ url: String(config.url), params: { ...(config.params as Record<string, unknown>) } })
    return { data: answer(String(config.url)), status: 200, statusText: 'OK', headers: {}, config }
  }
  return sent
}
const storeAnswer = (url: string) => (url.includes('logsearch') ? { lines: [], truncated: false, bytes: 0 } : { available: true, results: [] })

function refusing(status: number, detail: string, headers: Record<string, string> = {}) {
  client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    throw new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, null, { status, statusText: '', data: { detail }, headers, config })
  }
}

const note = (read: Partial<PanelRead>, panel: Panel = series) => renderToStaticMarkup(
  createElement(I18nextProvider, { i18n }, createElement(ReadNote, { panel, read: { result: null, loading: false, refreshing: false, unavailable: false, ...read } })))

const adapter = client.defaults.adapter
afterEach(() => {
  client.defaults.adapter = adapter
})

describe('where the reads go', () => {
  it("reads every store route under /obs/, each one of the module contract's twenty-one paths", async () => {
    expect(ROUTES).toHaveLength(21)
    const sent = answering(storeAnswer)
    await queryApi.range('kind-a', 'up', 100, 160, 15)
    await queryApi.exemplars('kind-a', 'up', 100, 160, 15)
    await queryApi.instant('kind-a', 'up', 160)
    await queryApi.labels('kind-a', { label: 'job', selector: 'up', since: '3600s' })
    await queryApi.metrics('kind-a', 'node_')
    await queryApi.logLabels('kind-a', { start: '2026-12-04T00:00:00Z', end: '2026-12-04T01:00:00Z' })
    await queryApi.logql('kind-a', '{app="web"}', '2026-12-04T00:00:00Z', '2026-12-04T01:00:00Z', 100)
    await queryApi.logMetric('kind-a', 'rate({app="web"}[1m])', { start: '2026-12-04T00:00:00Z', end: '2026-12-04T01:00:00Z', step: 60, instant: false })
    await queryApi.trace('kind-a', '0af7651916cd43dd8448eb211c80319c')
    await traceApi.search('kind-a', '{}', { start: '2026-12-04T00:00:00Z', end: '2026-12-04T01:00:00Z', limit: 20, spss: 3 })
    await traceApi.metrics('kind-a', '{} | rate()', { start: '2026-12-04T00:00:00Z', end: '2026-12-04T01:00:00Z', step: 60 })
    expect(sent.map((s) => s.url)).toEqual([
      '/obs/prometheus/query_range', '/obs/prometheus/query_exemplars', '/obs/prometheus/query', '/obs/prometheus/labels', '/obs/prometheus/metrics', '/obs/logsearch/labels', '/obs/logsearch/query',
      '/obs/logsearch/logql', '/obs/traces/trace', '/obs/traces/search', '/obs/traces/metrics',
    ])
    expect(sent[1].params).toEqual({ query: 'up', start: 100, end: 160, step: 15, cluster: 'kind-a' })
    for (const s of sent) expect(ROUTES, s.url).toContain(s.url.slice('/obs/'.length))
    expect(sent.every((s) => s.params.cluster === 'kind-a')).toBe(true)
  })

  it("reads a log or trace query of one namespace through that namespace's console route, with no dashboard, and the pool's route without one", async () => {
    const sent = answering(storeAnswer)
    const range = { start: '2026-12-04T00:00:00Z', end: '2026-12-04T01:00:00Z' }
    await queryApi.logLabels('kind-a', { ...range, namespace: 'apps' })
    await queryApi.logql('kind-a', '{app="web"}', range.start, range.end, 100, undefined, 'dash-1', 'apps')
    await queryApi.logMetric('kind-a', 'rate({app="web"}[1m])', { ...range, step: 60, instant: false }, undefined, 'dash-1', 'apps')
    await queryApi.trace('kind-a', '0af7651916cd43dd8448eb211c80319c', undefined, 'dash-1', 'apps')
    await traceApi.search('kind-a', '{}', { ...range, limit: 20, spss: 3 }, undefined, 'dash-1', 'apps')
    await traceApi.metrics('kind-a', '{} | rate()', { ...range, step: 60 }, undefined, 'dash-1', 'apps')
    expect(sent.map((s) => s.url)).toEqual([
      '/cluster/namespaces/apps/logsearch/labels', '/cluster/namespaces/apps/logsearch/query', '/cluster/namespaces/apps/logsearch/logql',
      '/cluster/namespaces/apps/traces/trace/0af7651916cd43dd8448eb211c80319c', '/cluster/namespaces/apps/traces/search', '/cluster/namespaces/apps/traces/metrics',
    ])
    for (const s of sent) expect(s.params, s.url).not.toHaveProperty('dashboard')
    expect(sent[3].params).toEqual({ cluster: 'kind-a' })
    // a name that would change the path is written as one path part
    const odd = answering(storeAnswer)
    await queryApi.logql('kind-a', '{a="b"}', range.start, range.end, 10, undefined, undefined, 'a/b')
    expect(odd[0].url).toBe('/cluster/namespaces/a%2Fb/logsearch/query')
    // a panel's request carries the namespace of its context, and nothing else changes without one
    const requests = panelRequests(logs, ctx({ namespace: 'apps', dashboard: 'dash-1' }))
    expect(requests[0]).toMatchObject({ kind: 'logs', namespace: 'apps' })
    expect(requests[0]).not.toHaveProperty('dashboard')
    expect(requestKey(requests[0])).not.toEqual(requestKey(panelRequests(logs, ctx())[0]))
    const read = answering(storeAnswer)
    await runRequest(requests[0])
    expect(read[0].url).toBe('/cluster/namespaces/apps/logsearch/query')
    expect(panelRequests(logs, ctx({ dashboard: 'dash-1' }))[0]).toMatchObject({ dashboard: 'dash-1' })
    expect(panelRequests(logs, ctx({ dashboard: 'dash-1' }))[0]).not.toHaveProperty('namespace')
  })

  it("asks an instant query at the end of the range as /prometheus/query's time, which k8s-service's own route reads too with the pool off", async () => {
    const sent = answering(storeAnswer)
    for (const r of panelRequests(series, ctx())) await runRequest(r)
    expect(sent.map((s) => s.url)).toEqual(['/obs/prometheus/query_range', '/obs/prometheus/query'])
    expect(sent[1].params).toEqual({ query: 'up', time: sent[0].params.end, cluster: 'kind-a' })
    // a fixed range in the past is read at its end, not at the store's now
    const past = answering(storeAnswer)
    const end = Date.UTC(2026, 10, 1, 12, 0, 0)
    await runRequest(panelRequests(series, ctx({ fromMs: end - 3_600_000, toMs: end }))[1])
    expect(past[0]).toMatchObject({ url: '/obs/prometheus/query', params: { time: end / 1000 } })
  })

  it('draws an instant vector as one point at the time read, and a range vector (x[5m]) in a table panel as its samples', async () => {
    const r = panelRequests({ kind: 'table', title: 'Memory', queries: [{ refId: 'A', expr: 'container_memory_working_set_bytes[5m]', instant: true }] }, ctx())[0]
    expect(r).toMatchObject({ kind: 'prometheus', instant: true, end: TO / 1000 })
    // the routes answer a range vector read at a time with its samples as points (k8s-service's instantItems)
    const sent = answering(() => ({ available: true, results: [{ metric: { pod: 'a' }, points: [{ t: TO / 1000 - 60, v: 1 }, { t: TO / 1000, v: 2.5 }] }, { metric: { pod: 'b' }, points: [] }] }))
    const ranged = await runRequest(r)
    expect(sent.map((s) => [s.url, s.params.time])).toEqual([['/obs/prometheus/query', TO / 1000]])
    expect(ranged.frames.map((f) => [f.labels.pod, f.times, f.values])).toEqual([['a', [TO / 1000 - 60, TO / 1000], [1, 2.5]], ['b', [], []]])
    const table = tableOf({ kind: 'table', queries: [] }, ranged.frames)
    expect(table.rows.map((row) => [row.cells['label:pod'], row.numbers['value:A']])).toEqual([['a', 2.5], ['b', null]])
    const read: PanelRead = { result: { frames: ranged.frames, moreSeries: 0, logs: [], logsTruncated: false }, loading: false, refreshing: false, unavailable: false }
    expect(panelState(read)).toBe('shown')
    // an instant vector: one point at the time read, null for a value Prometheus answered as NaN
    answering(() => ({ available: true, results: [{ metric: { pod: 'a' }, value: 0.25 }, { metric: { pod: 'b' }, value: null }] }))
    const vector = await runRequest(r)
    expect(vector.frames.map((f) => [f.labels.pod, f.times, f.values])).toEqual([['a', [TO / 1000], [0.25]], ['b', [TO / 1000], [null]]])
  })

  it("draws the series the query pool counted past those it keeps as the panel's \"n more\"", async () => {
    answering(() => ({ available: true, results: Array.from({ length: 200 }, (_, i) => ({ metric: { pod: `p${i}` }, points: [{ t: 1, v: i }] })), more: 31 }))
    const out = await runRequest(panelRequests({ ...series, queries: [{ refId: 'A', expr: 'up' }] }, ctx())[0])
    expect([out.frames.length, out.moreSeries]).toEqual([200, 31])
  })
})

describe('the dashboard a read names', () => {
  it("names the dashboard on a dashboard panel's log read and on no Prometheus read", async () => {
    const sent = answering(storeAnswer)
    for (const r of [...panelRequests(logs, ctx({ dashboard: 'd-7f3a' })), ...panelRequests(series, ctx({ dashboard: 'd-7f3a' }))]) await runRequest(r)
    expect(sent.map((s) => [s.url, s.params.dashboard])).toEqual([
      ['/obs/logsearch/query', 'd-7f3a'],
      ['/obs/prometheus/query_range', undefined],
      ['/obs/prometheus/query', undefined],
    ])
    expect(sent[0].params).toMatchObject({ q: '{app="web"} |= "error"', cluster: 'kind-a', limit: 1000 })
  })

  it('names none for a panel outside a dashboard, and keeps the two reads apart in the cache', async () => {
    const sent = answering(storeAnswer)
    const [explore] = panelRequests(logs, ctx())
    const [onDashboard] = panelRequests(logs, ctx({ dashboard: 'd-7f3a' }))
    expect(explore).not.toHaveProperty('dashboard')
    expect(onDashboard).toMatchObject({ kind: 'logs', dashboard: 'd-7f3a' })
    expect(requestKey(explore)).not.toEqual(requestKey(onDashboard))
    expect(requestKey(onDashboard)).toEqual(requestKey(panelRequests({ ...logs, title: 'Other' }, ctx({ dashboard: 'd-7f3a' }))[0]))
    await runRequest(explore)
    expect(sent).toHaveLength(1)
    expect(sent[0].params).not.toHaveProperty('dashboard')
  })
})

describe("a read outside the person's namespaces", () => {
  const empty = { frames: [], moreSeries: 0, logs: [], logsTruncated: false }
  const one = (expr: string) => panelRequests({ ...series, queries: [{ refId: 'A', expr }] }, ctx())[0]

  it('says the metric names the query pool named in place of "No data", and no name it did not send', async () => {
    answering(() => ({ available: true, results: [], namespaces: ['web'], outOfScope: ['node_cpu_seconds_total'] }))
    const result = await runRequest(one('sum(rate(node_cpu_seconds_total[5m])) / sum(kube_pod_info)'))
    expect(result.outOfScope).toEqual(['node_cpu_seconds_total'])
    const html = note({ result: { ...empty, outOfScope: result.outOfScope } })
    expect(html).toContain('data-testid="panel-out-of-scope">Outside your namespaces: the series of node_cpu_seconds_total carry no namespace.')
    expect(html).not.toContain('No data')
    expect(html).not.toContain('kube_pod_info')
  })

  it('takes none from an answer with series, nor from one without the field (the pool off, a grant of the whole cluster)', async () => {
    answering(() => ({ available: true, results: [{ metric: { pod: 'a' }, points: [{ t: 1, v: 1 }] }], outOfScope: ['up'] }))
    expect((await runRequest(one('up'))).outOfScope).toBeUndefined()
    answering(() => ({ available: true, results: [] }))
    const none = await runRequest(one('up'))
    expect(none.outOfScope).toBeUndefined()
    expect(note({ result: { ...empty, outOfScope: none.outOfScope } })).toContain('data-testid="panel-no-data">No data')
  })
})

describe('a read past the limit', () => {
  it("says the server's words and the wait its Retry-After names", async () => {
    const detail = 'too many dashboard queries: 240 a minute for each person on this server; the next in 3 s'
    refusing(429, detail, { 'retry-after': '3' })
    const error = await runRequest(panelRequests(series, ctx())[0]).catch((e: unknown) => e)
    const html = note({ error })
    expect(html).toContain('data-testid="panel-limited"')
    expect(html).toContain('data-retry-after="3"')
    expect(html).toContain(`Read limit reached; the next read can go in 3 s: ${detail}`)
    expect(html).not.toContain('panel-error')
  })

  it("says the log search's own minute, which names no wait, in its words alone", async () => {
    refusing(429, 'too many log searches: 20 per minute')
    const error = await runRequest(panelRequests(logs, ctx())[0]).catch((e: unknown) => e)
    const html = note({ error }, logs)
    expect(html).toContain('data-retry-after=""')
    expect(html).toContain('Read limit reached: too many log searches: 20 per minute')
  })

  it('keeps the lines of the other states as they were', async () => {
    refusing(403, 'You do not hold resource.prometheus.read')
    const refused = await runRequest(panelRequests(series, ctx())[0]).catch((e: unknown) => e)
    const refusedNote = note({ error: refused })
    expect(refusedNote).toContain('data-testid="panel-error" data-status="403"')
    expect(refusedNote).toContain('Permission needed: You do not hold resource.prometheus.read</p>')
    refusing(502, 'the store did not answer')
    const failed = await runRequest(panelRequests(series, ctx())[0]).catch((e: unknown) => e)
    expect(note({ error: failed })).toContain('data-status="502"')
    expect(note({ error: failed })).toContain('Could not read: the store did not answer</p>')
    const empty = { frames: [], moreSeries: 0, logs: [], logsTruncated: false }
    expect(note({ unavailable: true, result: empty })).toContain('This cluster has no Prometheus to read.')
    expect(note({ loading: true })).toContain('data-testid="panel-waiting">Reading…')
    expect(note({ result: empty })).toContain('data-testid="panel-no-data">No data')
    expect(note({ result: empty }, { ...series, fieldDefaults: { noValue: 'Nothing' } })).toContain('>Nothing<')
  })
})
