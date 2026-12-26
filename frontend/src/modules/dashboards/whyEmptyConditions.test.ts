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
import type { PanelRequest } from './queries'
import WhyEmpty from './WhyEmpty'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: { ...en, ...dashboardsEn } } }, interpolation: { escapeValue: false } })
})

let root: Root | null = null
let container: FakeNode
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  for (const f of Object.values(api)) f.mockReset()
})

const prom = (expr: string): PanelRequest => ({ kind: 'prometheus', refId: 'A', cluster: 'c1', expr, instant: false, start: 0, end: 3600, step: 15, interval: '' })
const logs: PanelRequest = { kind: 'logs', refId: 'A', cluster: 'c1', expr: '{app="shop"}', start: '2026-01-01T00:00:00Z', end: '2026-01-01T01:00:00Z', limit: 500 }

async function draw(request: PanelRequest, onQuery?: (q: string) => void) {
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const exprs = request.kind === 'prometheus' ? [request.expr] : []
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(I18nextProvider, { i18n }, createElement(WhyEmpty, { cluster: 'c1', exprs, since: '3600s', queries: [request], onQuery }))))
  })
}
const press = async () => {
  await act(async () => { propsOf(byTestId(container, 'why-empty-ask')!).onClick?.({}) })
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
    await draw(prom('x_total{app="shop"}'))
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
