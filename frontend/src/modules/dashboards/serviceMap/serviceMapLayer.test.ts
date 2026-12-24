import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider, type QueryKey } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import dashboardsEn from '../locales/en.json'

// /service-map tells the floating chat what its notes say: the namespace list that could not be read, and a call read that
// was refused or failed, each with the reason.

const told = vi.hoisted(() => ({ layers: [] as unknown[] }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: unknown) => { told.layers.push(input ?? null) } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('../strings', () => ({}))
vi.mock('../panels/NodeGraphPanel', () => ({ GraphDrawing: () => null }))

import ServiceMapPage from './ServiceMapPage'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: { ...en, dashboards: (dashboardsEn as { dashboards: unknown }).dashboards } } }, interpolation: { escapeValue: false } })
})

const failure = (status: number, detail: string) => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data: { detail } } })
const failedRead = (qc: QueryClient, key: QueryKey, err: Error) => {
  const q = qc.getQueryCache().build(qc, { queryKey: key })
  q.setState({ ...q.state, status: 'error', error: err, errorUpdatedAt: Date.now(), fetchFailureCount: 1 })
}
const draw = (qc: QueryClient, at: string) => {
  told.layers.length = 0
  const html = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [at] }, createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n }, createElement(ServiceMapPage)))))
  return { html, layer: told.layers.at(-1) as { summary: string; data: Record<string, unknown> } }
}
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, refetchOnMount: false } } })

describe('/service-map layer', () => {
  it('says a namespace list that failed, with the reason the screen shows', () => {
    const qc = client()
    failedRead(qc, ['dashboards', 'servicemap', 'namespaces', 'c1'], failure(502, 'api down'))
    const { html, layer } = draw(qc, '/service-map')
    expect(html).toContain('data-testid="service-map-namespaces-failed"')
    expect(layer.data).toMatchObject({ state: 'no_namespace', namespaces_failed: { status: 502 } })
    expect(layer.summary).toContain('api down')
  })
  it('says a namespace list that was refused as refused, not as failed, on the screen and to the chat', () => {
    const qc = client()
    failedRead(qc, ['dashboards', 'servicemap', 'namespaces', 'c1'], failure(403, 'no list'))
    const { html, layer } = draw(qc, '/service-map')
    expect(html).toContain('data-testid="service-map-namespaces-refused"')
    expect(html).not.toContain('service-map-namespaces-failed')
    expect(layer.data).toMatchObject({ namespaces_refused: 'no list' })
  })
  it('says a call read that was refused apart from one that failed, with the reason', () => {
    for (const [status, state] of [[403, 'refused'], [500, 'failed']] as const) {
      const qc = client()
      const q = qc.getQueryCache().findAll({ queryKey: ['dashboards', 'servicemap'] })
      expect(q).toHaveLength(0)
      draw(qc, '/service-map?namespace=shop')
      const key = qc.getQueryCache().getAll().find((x) => x.queryKey.length > 4)!.queryKey
      failedRead(qc, key, failure(status, 'reason here'))
      const { layer } = draw(qc, '/service-map?namespace=shop')
      expect(layer.data).toMatchObject({ state, reason: 'reason here' })
    }
  })
})
