import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import SilenceList from './SilenceList'
import IncidentList from './IncidentList'

// The Silences and Incidents tabs tell the floating chat when their list could not be read.

type Layer = { source?: string; summary?: string; data?: Record<string, any> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input) layers.push(input) } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10 }) }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { layers.length = 0 })

const render = (key: unknown[], status: number, detail: string, element: ReturnType<typeof createElement>, held?: unknown) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  const q = qc.getQueryCache().build(qc, { queryKey: key })
  q.setState({ ...q.state, data: held, status: 'error', error: Object.assign(new Error(detail), { response: { status, data: { detail } } }) as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
  const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, element)))
  return { html, layer: layers[layers.length - 1] }
}

describe('the Silences tab, told to the floating chat', () => {
  const silences = () => createElement(SilenceList, { canExpire: false })
  it('says a read that did not answer failed, with its reason', () => {
    const { html, layer } = render(['alert-inbox', 'silences', 'c1'], 502, 'the store did not answer', silences())
    expect(html).toContain('data-testid="silence-failed"')
    expect(layer?.data?.failed).toEqual({ status: 502, reason: 'the store did not answer' })
  })
  it('says a refused read was refused', () => {
    const { layer } = render(['alert-inbox', 'silences', 'c1'], 403, 'forbidden', silences())
    expect(layer?.data?.refused).toBe('forbidden')
  })
})

describe('the Incidents tab, told to the floating chat', () => {
  const incidents = () => createElement(IncidentList, { cluster: 'c1', onOpenAlert: () => {} })
  it('says a read that did not answer failed, with its reason', () => {
    const { html, layer } = render(['alert-inbox', 'incidents', 'c1'], 502, 'the store did not answer', incidents())
    expect(html).toContain('data-testid="incident-empty"')
    expect(html).toContain('the store did not answer')
    expect(layer?.data?.failed).toEqual({ status: 502, reason: 'the store did not answer' })
  })
  it('says a refused read was refused', () => {
    const { layer } = render(['alert-inbox', 'incidents', 'c1'], 403, 'forbidden', incidents())
    expect(layer?.data?.refused).toBe('forbidden')
  })
})

describe('the Silences and Incidents tabs read again after they were read', () => {
  const INCIDENT = { id: 'i1', cluster: 'c1', title: 'payments down', state: 'open', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', resolved_at: null, alert_count: 2, suggested_count: 0, top_severity: 'critical', first_at: null, last_at: null }
  const SILENCE = { id: 's1', state: 'active', scope: 'cluster', matchers: ['alertname=Down'], createdBy: 'a', comment: '', endsAt: '2026-12-31T00:00:00Z' }
  it('says the Incidents refresh failed beside the rows held', () => {
    const { html } = render(['alert-inbox', 'incidents', 'c1'], 502, 'the store did not answer', createElement(IncidentList, { cluster: 'c1', onOpenAlert: () => {} }), { items: [INCIDENT], total: 1 })
    expect(html).toContain('payments down')
    expect(html).toContain('data-testid="incident-refresh-failed"')
  })
  it('says the Silences refresh failed beside the rows held', () => {
    const { html } = render(['alert-inbox', 'silences', 'c1'], 502, 'the store did not answer', createElement(SilenceList, { canExpire: false }), [SILENCE])
    expect(html).toContain('alertname=Down')
    expect(html).toContain('data-testid="silence-refresh-failed"')
  })
})

