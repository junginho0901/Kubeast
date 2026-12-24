import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import en from '@/i18n/locales/en.json'
import dashboardsEn from './locales/en.json'

// The import page's read of whether the import by number is on: a refusal and a failure are said on the page and told to the
// floating chat, each as itself; the service that has it off (a 404, which reads as null) draws nothing.

const told = vi.hoisted(() => ({ layers: [] as unknown[] }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: unknown) => { told.layers.push(input ?? null) } }))
vi.mock('./strings', () => ({}))

import GrafanaComImport from './GrafanaComImport'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: { ...en, dashboards: (dashboardsEn as { dashboards: unknown }).dashboards } } }, interpolation: { escapeValue: false } })
})

const fields = { name: '', folder: '', cluster: '*', visibility: 'private' as const, message: '' }
const failure = (status: number, detail: string) => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data: { detail } } })
const draw = (error?: Error) => {
  told.layers.length = 0
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, refetchOnMount: false } } })
  const q = qc.getQueryCache().build(qc, { queryKey: ['dashboards', 'import', 'grafana-com'] })
  if (error) q.setState({ ...q.state, status: 'error', error, errorUpdatedAt: Date.now(), fetchFailureCount: 1 })
  else q.setState({ ...q.state, status: 'success', data: null, dataUpdatedAt: Date.now() })
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(I18nextProvider, { i18n }, createElement(GrafanaComImport, { fields, onOutcome: () => {}, disabled: false, onBusy: () => {} }))))
  return { html, layer: told.layers.at(-1) as { source: string; part?: boolean; summary: string; data: Record<string, unknown> } | null }
}

describe('the import by number status read', () => {
  it('says a refusal as refused, with the reason, on the page and to the chat', () => {
    const { html, layer } = draw(failure(403, 'no import for you'))
    expect(html).toContain('data-testid="import-gnet-refused"')
    expect(html).toContain('You may not read whether the import by number is on: no import for you')
    expect(layer).toMatchObject({ source: 'GrafanaComImport', part: true, data: { refused: 'no import for you' } })
  })
  it('says a failure as failed, with the reason, on the page and to the chat', () => {
    const { html, layer } = draw(failure(500, 'store down'))
    expect(html).toContain('data-testid="import-gnet-failed"')
    expect(html).toContain('could not be read: store down')
    expect(layer).toMatchObject({ data: { failed: { status: 500, reason: 'store down' } } })
  })
  it('draws nothing, and tells nothing, where the service has the import off', () => {
    const { html, layer } = draw()
    expect(html).toBe('')
    expect(layer).toBeNull()
  })
})
