import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'

// What a Helm release's page tells the floating chat when the release could not be read.

type Layer = { source?: string; summary?: string; data?: Record<string, any> }
const layers: Layer[] = []
// the failure line under the page registers its own layer beside the page's
const notices: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input) ((input.source ?? 'base') === 'base' ? layers : notices).push(input) } }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => false }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/services/useHelmWatchList', () => ({ useHelmWatchList: () => {} }))
import ReleaseDetail from './ReleaseDetail'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { layers.length = 0; notices.length = 0 })

const RELEASE = { name: 'shop', namespace: 'web', status: 'deployed', revision: 3, chart: 'shop-1.0.0', chartVersion: '1.0.0', appVersion: '1', updated: '2026-12-01T00:00:00Z', description: 'ok' }
const open = (status: number, detail: string, held?: unknown) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  const q = qc.getQueryCache().build(qc, { queryKey: ['helm-release', 'web', 'shop'] })
  q.setState({ ...q.state, data: held, status: 'error', error: Object.assign(new Error(detail), { response: { status, data: { detail } } }) as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
  const html = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/helm/releases/web/shop'] }, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc },
    createElement(Routes, null, createElement(Route, { path: '/helm/releases/:namespace/:name', element: createElement(ReleaseDetail) }))))))
  return { html, layer: layers[layers.length - 1] }
}

describe('a Helm release that could not be read, told to the floating chat', () => {
  it('says a read that did not answer failed, with its reason', () => {
    const { html, layer } = open(502, 'the cluster did not answer')
    expect(html).toContain('data-testid="helm-release-loadFailed"')
    expect(layer?.data?.failed).toEqual({ status: 502, reason: 'the cluster did not answer' })
  })
  it('says a refused read was refused', () => {
    const { html, layer } = open(403, 'forbidden')
    expect(html).toContain('data-testid="helm-release-forbidden"')
    expect(layer?.data?.refused).toBe('forbidden')
  })
})

describe('a Helm release read again after it was read', () => {
  for (const [status, key, told] of [[404, 'helm-release-notFound', { not_found: true }], [403, 'helm-release-forbidden', { refused: 'gone' }]] as const) {
    it(`tells a ${status} as that, not the release held from before`, () => {
      const { html, layer } = open(status, 'gone', RELEASE)
      expect(html).toContain(`data-testid="${key}"`)
      expect(layer?.summary).not.toContain('deployed')
      expect(JSON.stringify(layer?.data)).not.toContain('deployed')
      expect(layer?.data).toMatchObject(told)
    })
  }
  // any other failure keeps the last release on screen, and both the page and the chat say the read again failed
  it('keeps the release held from before after a 500, and says on the page and to the chat that the read again failed', () => {
    const { html, layer } = open(500, 'release storage down', RELEASE)
    expect(html).not.toContain('helm-release-loadFailed')
    expect(html).toContain('data-testid="refresh-failed"')
    expect(html).toContain('release storage down')
    expect(layer?.summary).toContain('rev 3')
    expect(notices.find((n) => n.source === 'RefreshFailure')?.data).toMatchObject({ notice: 'refresh_failed', reason: 'release storage down' })
  })
  it('says a release that was never there was not found', () => {
    const { layer } = open(404, 'release: not found')
    expect(layer?.summary).toContain('not found')
    expect(layer?.data).toMatchObject({ not_found: true })
  })
})

