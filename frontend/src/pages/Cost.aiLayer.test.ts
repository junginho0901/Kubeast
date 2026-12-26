import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import ko from '@/i18n/locales/ko.json'
import Cost from './Cost'

// What the Cost page tells the floating chat when it has no table: OpenCost answered that it is not there, the status read
// was refused, or it did not answer.

vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10 }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
type Layer = { source?: string; summary?: string; data?: Record<string, any> }
const layers: Layer[] = []
const refreshLayers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input && (input.source ?? 'base') === 'base') layers.push(input); if (input?.source === 'RefreshFailure') refreshLayers.push(input) } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en }, ko: { translation: ko } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { layers.length = 0; refreshLayers.length = 0 })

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
  it('says OpenCost was not found, and where it was looked for, when it answered so', () => {
    const { html, layer } = open((qc) => qc.setQueryData(STATUS, { available: false }))
    expect(html).toContain('data-testid="cost-not-installed"')
    // only four namespaces are searched: not found there is not "not installed"
    expect(html).toContain('OpenCost was not found on this cluster')
    expect(html).toContain('in the namespaces opencost, kubecost, monitoring and cost')
    expect(html).not.toContain('OpenCost is not installed')
    expect(layer.summary).toContain('port 9003 in the namespaces opencost, kubecost, monitoring and cost')
    expect(layer.data?.not_found).toBe('opencost')
    expect(layer.data?.looked_for).toEqual({ service_name_contains: 'opencost', port: 9003, namespaces: ['opencost', 'kubecost', 'monitoring', 'cost'] })
    expect(layer.data).not.toHaveProperty('not_installed')
  })
  it('says in Korean too that it was not found and where it was looked for', async () => {
    await i18n.changeLanguage('ko')
    const { html } = open((qc) => qc.setQueryData(STATUS, { available: false }))
    await i18n.changeLanguage('en')
    expect(html).toContain('OpenCost를 찾지 못했습니다')
    expect(html).toContain('opencost · kubecost · monitoring · cost Namespace')
    expect(html).not.toContain('설치되어 있지 않')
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

const COST_KEY = ['cluster', 'cost', '24h', 'namespace']
const COST = {
  window: '24h', aggregate: 'namespace', currency: 'USD', source: { namespace: 'opencost', service: 'opencost', port: 9003 }, scoped: false, generated_at: '2026-12-01T00:00:00Z',
  rows: [{ name: 'shop', namespace: 'shop', cpu_cost: 1, ram_cost: 1, gpu_cost: 0, pv_cost: 0, network_cost: 0, load_balancer_cost: 0, total_cost: 2, cpu_core_hours: 1, ram_byte_hours: 1, cpu_efficiency: 1, ram_efficiency: 1, total_efficiency: 1, minutes: 60 }],
  totals: { cpu_cost: 1, ram_cost: 1, gpu_cost: 0, pv_cost: 0, network_cost: 0, load_balancer_cost: 0, total_cost: 2, cpu_core_hours: 1, ram_byte_hours: 1 },
}
const readFailed = (key: unknown[], status: number, detail: string, held?: unknown) => (qc: QueryClient) => {
  const q = qc.getQueryCache().build(qc, { queryKey: key })
  q.setState({ ...q.state, data: held, status: 'error', error: Object.assign(new Error(detail), { response: { status, data: { detail } } }) as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
}

describe('Cost beyond the status read, told to the floating chat', () => {
  it('says OpenCost was not found, with the server\'s words, not that it is not installed', () => {
    const { layer } = open((qc) => qc.setQueryData(STATUS, { available: false, source: 'none', message: 'OpenCost not found in this cluster (a Service named *opencost* on port 9003 answering /healthz)' }))
    expect(layer.summary).toContain('was not found')
    expect(layer.summary).not.toContain('not installed')
    expect(layer.data?.message).toContain('answering /healthz')
  })
  it('says a refused cost table was refused', () => {
    const { layer } = open((qc) => { qc.setQueryData(STATUS, { available: true }); readFailed(COST_KEY, 403, 'forbidden')(qc) })
    expect(layer.data?.refused).toBe('forbidden')
    expect(layer.summary).toContain('refused')
  })
  it('says a cost table that did not answer failed, with its reason', () => {
    const { layer } = open((qc) => { qc.setQueryData(STATUS, { available: true }); readFailed(COST_KEY, 502, 'opencost did not answer')(qc) })
    expect(layer.data?.failed).toEqual({ status: 502, reason: 'opencost did not answer' })
  })
  it('keeps the table and its numbers in the chat when a later status read fails', () => {
    const { html, layer } = open((qc) => { qc.setQueryData(COST_KEY, COST); errorOf(502, 'the cluster did not answer', { available: true })(qc) })
    expect(html).toContain('data-testid="cost-table"')
    expect(layer.summary).toContain('Cost by namespace')
    expect(layer.data?.status_failed).toBeUndefined()
  })
  it('says the table failed to be read again, beside the numbers held (the screen draws the failure line)', () => {
    const { html } = open((qc) => { qc.setQueryData(STATUS, { available: true }); readFailed(COST_KEY, 502, 'opencost did not answer', COST)(qc) })
    // 0.9.0 keeps the rows and says the failure in the Refresh failure line, which tells the chat itself
    expect(html).toContain('data-testid="refresh-failed"')
    expect(html).toContain('data-testid="cost-table"')
    expect(refreshLayers[refreshLayers.length - 1]?.data).toMatchObject({ notice: 'refresh_failed', reason: 'opencost did not answer' })
  })
})
