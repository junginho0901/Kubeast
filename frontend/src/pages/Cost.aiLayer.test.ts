import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import Cost from './Cost'

// What the Cost page tells the floating chat when it has no table: OpenCost answered that it is not there, the status read
// was refused, or it did not answer.

vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10 }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
type Layer = { source?: string; summary?: string; data?: Record<string, any> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input && (input.source ?? 'base') === 'base') layers.push(input) } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { layers.length = 0 })

const STATUS = ['cluster', 'cost-status']
const open = (set: (qc: QueryClient) => void) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  set(qc)
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(Cost)))))
  return { html, layer: layers[layers.length - 1] }
}
const errorOf = (status: number, detail: string, data?: unknown) => (qc: QueryClient) => {
  const q = qc.getQueryCache().build(qc, { queryKey: STATUS })
  q.setState({ ...q.state, data, status: 'error', error: { response: { status, data: { detail } }, message: detail } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
}

describe('Cost without a table, told to the floating chat', () => {
  it('says OpenCost is not installed when it answered so', () => {
    const { html, layer } = open((qc) => qc.setQueryData(STATUS, { available: false }))
    expect(html).toContain('data-testid="cost-not-installed"')
    expect(layer.data?.notice).toBe('not_installed')
  })
  it('says a status read that did not answer failed, not that OpenCost is not installed', () => {
    const { html, layer } = open(errorOf(502, 'the cluster did not answer'))
    expect(html).toContain('data-testid="cost-status-failed"')
    expect(html).not.toContain('cost-not-installed')
    expect(layer.data?.status_failed).toEqual({ status: 502, reason: 'the cluster did not answer' })
  })
  it('says a refused status read was refused', () => {
    const { html, layer } = open(errorOf(403, 'forbidden'))
    expect(html).toContain('data-testid="cost-status-refused"')
    expect(layer.data?.status_refused).toBe('forbidden')
  })
  it('keeps the page when a later status read fails after a good one', () => {
    const { html } = open(errorOf(502, 'the cluster did not answer', { available: true }))
    expect(html).not.toContain('cost-status-failed')
    expect(html).not.toContain('cost-not-installed')
  })
})
