import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'

// What a Helm release's page tells the floating chat when the release could not be read.

type Layer = { source?: string; summary?: string; data?: Record<string, any> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input && (input.source ?? 'base') === 'base') layers.push(input) } }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => false }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/services/useHelmWatchList', () => ({ useHelmWatchList: () => {} }))
import ReleaseDetail from './ReleaseDetail'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { layers.length = 0 })

const open = (status: number, detail: string) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  const q = qc.getQueryCache().build(qc, { queryKey: ['helm-release', 'web', 'shop'] })
  q.setState({ ...q.state, status: 'error', error: Object.assign(new Error(detail), { response: { status, data: { detail } } }) as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
  const html = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/helm/releases/web/shop'] }, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc },
    createElement(Routes, null, createElement(Route, { path: '/helm/releases/:namespace/:name', element: createElement(ReleaseDetail) }))))))
  return { html, layer: layers[layers.length - 1] }
}

describe('a Helm release that could not be read, told to the floating chat', () => {
  it('says a read that did not answer failed, with its reason', () => {
    const { html, layer } = open(502, 'the cluster did not answer')
    expect(html).toContain('data-testid="helm-release-loadFailed"')
    expect(layer?.data?.release_failed).toEqual({ status: 502, reason: 'the cluster did not answer' })
  })
  it('says a refused read was refused', () => {
    const { html, layer } = open(403, 'forbidden')
    expect(html).toContain('data-testid="helm-release-forbidden"')
    expect(layer?.data?.release_refused).toBe('forbidden')
  })
})
