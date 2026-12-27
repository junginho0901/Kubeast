import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The "Why is it empty?" button's look at the query's own conditions: nothing is read before the press, the scrape
// targets come first for a metric query, and a panel of logs or traces reads none.

await vi.hoisted(async () => (await import('./panels/fakeDom')).installFakeDom())

const api = vi.hoisted(() => ({ labels: vi.fn(), instant: vi.fn(), logql: vi.fn(), logLabels: vi.fn(), search: vi.fn(), get: vi.fn() }))
vi.mock('./api', () => ({ queryApi: { labels: api.labels, instant: api.instant, logql: api.logql, logLabels: api.logLabels }, traceApi: { search: api.search }, QUERY_BASE: '/obs', dashboardsApi: {} }))
vi.mock('@/services/api/client', () => ({ client: { get: api.get } }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import en from '@/i18n/locales/en.json'
import dashboardsEn from './locales/en.json'
import { byTestId, propsOf, type FakeNode } from './panels/fakeDom'
import type { AdhocFilter } from './adhoc'
import type { PanelRequest } from './queries'
import WhyEmpty from './WhyEmpty'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: { ...en, ...dashboardsEn } } }, interpolation: { escapeValue: false } })
})

let root: Root | null = null
let client: QueryClient
let container: FakeNode
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  for (const f of Object.values(api)) f.mockReset()
})

const prom = (expr: string): PanelRequest => ({ kind: 'prometheus', refId: 'A', cluster: 'c1', expr, instant: false, start: 0, end: 3600, step: 15, interval: '' })
const logs: PanelRequest = { kind: 'logs', refId: 'A', cluster: 'c1', expr: '{app="shop"}', start: '2026-01-01T00:00:00Z', end: '2026-01-01T01:00:00Z', limit: 500 }

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })

async function draw(request: PanelRequest, onQuery?: (q: string) => void, more: { client?: QueryClient; since?: string; span?: number; limited?: boolean; filters?: AdhocFilter[] } = {}) {
  if (!root) {
    container = (document as unknown as { container: () => FakeNode }).container()
    root = createRoot(container as unknown as Element)
    client = more.client ?? newClient()
  }
  const exprs = request.kind === 'prometheus' ? [request.expr] : []
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(I18nextProvider, { i18n }, createElement(WhyEmpty, { cluster: 'c1', exprs, since: more.since ?? '3600s', span: more.span, queries: [request], onQuery, limited: more.limited, filters: more.filters }))))
  })
}
const unmount = async () => {
  await act(async () => { root?.unmount() })
  root = null
}
const press = async () => {
  await act(async () => { propsOf(byTestId(container, 'why-empty-ask')!).onClick?.({}) })
  await settle()
}
const settle = async () => {
  for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}
const reads = () => Object.values(api).reduce((n, f) => n + f.mock.calls.length, 0)
const up = { data: { available: true, targets: [{ job: 'api', instance: 'a:1', health: 'up' }] } }

describe('why-empty and the conditions of the query', () => {
  it('reads nothing before the press', async () => {
    await draw(prom('x_total{app="shop"}'))
    expect(reads()).toBe(0)
    await act(async () => { root!.unmount() })
    root = null
    await draw(logs)
    expect(reads()).toBe(0)
  })

  it('reads the targets, then the label of the condition, and says which one and what there is', async () => {
    api.get.mockResolvedValue(up)
    api.labels.mockResolvedValue({ available: true, values: ['shop-api'] })
    const onQuery = vi.fn()
    await draw(prom('x_total{app="shop"}'), onQuery)
    await press()
    const said = byTestId(container, 'why-condition')!
    expect(said.textContent).toContain('Nothing matches app="shop".')
    expect(said.textContent).toContain('shop-api')
    expect([api.get.mock.calls.length, api.labels.mock.calls.length, api.instant.mock.calls.length]).toEqual([1, 1, 0])
  })

  it('stops at a target that is down', async () => {
    api.get.mockResolvedValue({ data: { available: true, targets: [{ job: 'api', instance: 'a:1', health: 'down' }] } })
    await draw(prom('x_total{job="api", app="shop"}'))
    await press()
    expect(byTestId(container, 'why-empty-down')).toBeDefined()
    expect(byTestId(container, 'why-condition')).toBeUndefined()
    expect(api.labels).not.toHaveBeenCalled()
  })

  it('reads no scrape targets for a panel of log lines', async () => {
    api.logLabels.mockResolvedValue({ values: ['shop-api'] })
    await draw(logs)
    await press()
    expect(api.get).not.toHaveBeenCalled()
    expect(byTestId(container, 'why-condition')!.textContent).toContain('Nothing matches app="shop".')
  })

  it('says a failed read and blames no condition', async () => {
    api.logLabels.mockRejectedValue({ response: { status: 403, data: { detail: 'not allowed' } }, message: 'x' })
    await draw(logs)
    await press()
    expect(byTestId(container, 'why-condition-failed')!.textContent).toBe('The conditions could not be checked: not allowed')
    expect(byTestId(container, 'why-condition')).toBeUndefined()
  })
})

describe('what the button does not claim', () => {
  const said = () => byTestId(container, 'why-condition')!.textContent
  const labels = (answer: object) => api.labels.mockResolvedValue({ available: true, values: ['shop'], ...answer })

  it('says only that the targets are up while the conditions say otherwise', async () => {
    api.get.mockResolvedValue(up)
    labels({})
    api.instant.mockImplementation(async (_c: string, q: string) => ({ available: true, results: q.includes('> 5') ? [] : [{}] }))
    await draw(prom('sum(rate(x_total{app="shop"}[5m])) > 5'))
    await press()
    expect(container.textContent).toContain('Every target of api is up.')
    expect(container.textContent).not.toContain('match nothing')
    expect(said()).toContain('nothing is left after > 5')
  })

  it('goes on to the conditions when a target is down and the query names no job', async () => {
    api.get.mockResolvedValue({ data: { available: true, targets: [{ job: 'kube-proxy', instance: 'b:1', health: 'down' }] } })
    labels({ values: ['shop-api'] })
    await draw(prom('x_total{app="shop"}'))
    await press()
    expect(byTestId(container, 'why-empty-down')).toBeDefined()
    expect(said()).toContain('Nothing matches app="shop".')
  })

  it('judges nothing from labels of a shorter range or from part of a store', async () => {
    api.get.mockResolvedValue(up)
    for (const answer of [{ values: ['cart'], since: '168h0m0s' }, { values: ['cart'], warnings: ['part'] }]) {
      labels(answer)
      api.instant.mockResolvedValue({ available: true, results: [], warnings: ['part'] })
      await draw(prom('x_total{app="shop"}'), undefined, { since: '2592000s' })
      await press()
      expect(byTestId(container, 'why-condition')!.textContent).toBe('The query’s conditions could not be judged.')
      await unmount()
    }
  })

  it('judges nothing from a partial log answer, LogQL or LogsQL', async () => {
    api.logLabels.mockResolvedValue({ values: ['cart'], warnings: ['part'] })
    api.logql.mockResolvedValue({ lines: [], truncated: false, warnings: ['part'] })
    for (const expr of ['{app="shop"}', '{app="shop"} |= "x"', 'app:=shop', 'app:=shop boom']) {
      await draw({ ...logs, expr } as PanelRequest)
      await press()
      expect(said(), expr).toBe('The query’s conditions could not be judged.')
      await unmount()
    }
  })

  it('says a step where the store remarks on the query, which is no partial answer', async () => {
    api.get.mockResolvedValue(up)
    labels({})
    api.instant.mockImplementation(async (_c: string, q: string) => (q.includes('histogram_quantile') ? { available: true, results: [], warnings: ['PromQL warning: bucket label "le" is missing or has a malformed value of "" for metric name "h_bucket" (1:20)'] } : { available: true, results: [{}] }))
    await draw(prom('histogram_quantile(0.9, sum by (pod) (rate(h_bucket[5m])))'))
    await press()
    expect(said()).toContain('nothing is left after histogram_quantile')
  })

  it('blames no filter of the viewer from part of a store or labels of a shorter range', async () => {
    const filters = [{ key: 'app', operator: '=', value: 'shop' }] as AdhocFilter[]
    for (const answer of [{ values: ['cart'], since: '168h0m0s' }, { values: ['cart'], warnings: ['part'] }]) {
      api.get.mockResolvedValue(up)
      labels(answer)
      api.instant.mockResolvedValue({ available: true, results: [{}] })
      await draw(prom('x_total{app="shop"}'), undefined, { since: '2592000s', filters })
      await press()
      expect(container.textContent).not.toContain('No series matches')
      await unmount()
    }
  })

  it('reads once a press, whatever a refresh moves: the ends, or the end alone (today so far)', async () => {
    api.logLabels.mockResolvedValue({ values: ['cart'] })
    await draw(logs)
    await press()
    const first = reads()
    for (const [start, end] of [['2026-01-01T00:01:00Z', '2026-01-01T01:01:00Z'], ['2026-01-01T00:00:00Z', '2026-01-01T01:02:00Z']]) {
      await draw({ ...logs, start, end } as PanelRequest)
      await settle()
    }
    expect(reads()).toBe(first)
  })

  it('says a limited person was answered within their namespaces', async () => {
    api.logLabels.mockResolvedValue({ values: ['cart'] })
    await draw(logs, undefined, { limited: true })
    await press()
    expect(said()).toContain('This looked only within the namespaces you can read.')
  })
})

describe('why-empty and a window that reaches before the range', () => {
  const env: AdhocFilter = { key: 'env', operator: '=', value: 'prod' }
  const sinces = () => api.labels.mock.calls.map((c) => (c[1] as { since?: string }).since)

  it('asks nothing of the labels, the viewer\'s filters included, when the window is longer than the range', async () => {
    api.get.mockResolvedValue(up)
    api.instant.mockResolvedValue({ available: true, results: [] })
    api.labels.mockResolvedValue({ available: true, values: [] })
    await draw(prom('increase(x_total{app="batch",env="prod"}[24h]) > 5'), undefined, { span: 3600, filters: [env] })
    await press()
    expect(api.labels).not.toHaveBeenCalled()
  })

  it('reads the labels as much further back as the window', async () => {
    api.get.mockResolvedValue(up)
    api.instant.mockResolvedValue({ available: true, results: [] })
    api.labels.mockResolvedValue({ available: true, values: ['shop'] })
    await draw(prom('rate(x_total{app="shop",env="prod"}[5m])'), undefined, { span: 3600, filters: [env] })
    await press()
    expect(api.labels).toHaveBeenCalled()
    expect(new Set(sinces())).toEqual(new Set(['3900s']))
  })

  it('reads the log lines of a count from its window before the range', async () => {
    api.logql.mockResolvedValue({ lines: [] })
    api.logLabels.mockResolvedValue({ values: ['shop'] })
    await draw({ kind: 'logMetric', refId: 'A', cluster: 'c1', expr: 'count_over_time({app="shop"}[5m])', instant: false, start: 3600, end: 7200, step: 15 }, undefined, { span: 3600 })
    await press()
    expect(api.logql.mock.calls[0][2]).toBe(new Date(3300 * 1000).toISOString())
  })
})
