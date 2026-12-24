import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import PolicyReports from './PolicyReports'

// The read that finds the policy reports: a cluster without it says so, and a read that did not answer says that (never "not
// installed"); the floating chat is told the same, in the page's own layer.

vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10, fit: false }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
type Layer = { source?: string; summary?: string; data?: Record<string, any> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input && (input.source ?? 'base') === 'base') layers.push(input) } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { layers.length = 0 })

const STATUS_KEY = ['cluster', 'policyreports', 'status']
function open(status: (qc: QueryClient) => void): { html: string; layer: Layer | undefined } {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  status(qc)
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(PolicyReports)))))
  return { html, layer: layers[layers.length - 1] }
}
const fail = (status: number, detail: string) => (qc: QueryClient) => {
  const q = qc.getQueryCache().build(qc, { queryKey: STATUS_KEY })
  q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status, data: { detail } }, message: `Request failed with status code ${status}` } as never })
}

describe('PolicyReports status layer', () => {
  it('a cluster without it says so, on screen and to the chat', () => {
    const { html, layer } = open((qc) => qc.setQueryData(STATUS_KEY, { enabled: true, installed: false }))
    expect(html).toContain('policy-reports-not-installed')
    expect(layer?.summary).toContain('not installed')
    expect(layer?.data).toMatchObject({ not_installed: 'policyreports' })
  })

  it('a refused read says refused with its reason, not "not installed"', () => {
    const { html, layer } = open(fail(403, 'no way'))
    expect(html).toContain('policy-reports-status-refused')
    expect(html).not.toContain('policy-reports-not-installed')
    expect(layer?.data).toMatchObject({ status_refused: 'no way' })
  })

  it('a failed read says failed with its reason, not "not installed"', () => {
    const { html, layer } = open(fail(502, 'upstream down'))
    expect(html).toContain('policy-reports-status-failed')
    expect(html).not.toContain('policy-reports-not-installed')
    expect(layer?.data).toMatchObject({ status_failed: { status: 502, reason: 'upstream down' } })
  })

  it('a read again that fails while the last answer is held keeps the page and says nothing of the status', () => {
    const { html } = open((qc) => {
      qc.setQueryData(STATUS_KEY, { enabled: true, installed: true })
      const q = qc.getQueryCache().build(qc, { queryKey: STATUS_KEY })
      q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status: 502, data: { detail: 'upstream down' } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
    })
    expect(html).not.toContain('policy-reports-status-failed')
    expect(html).not.toContain('policy-reports-status-refused')
  })
  const errored = (qc: QueryClient, key: unknown[], status: number, detail: string) => {
    const q = qc.getQueryCache().build(qc, { queryKey: key })
    q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status, data: { detail } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
  }

  it('the "not installed" card stays when a status read again fails while that answer is held', () => {
    const { html } = open((qc) => { qc.setQueryData(STATUS_KEY, { enabled: true, installed: false }); errored(qc, STATUS_KEY, 502, 'down') })
    expect(html).toContain('policy-reports-not-installed')
  })

  it('a table whose read failed says so in its row (this stays as it is)', () => {
    const { html } = open((qc) => {
      qc.setQueryData(STATUS_KEY, { enabled: true, installed: true })
      errored(qc, ['cluster', 'policyreports', 'summary', ''], 500, 'summary failed')
    })
    expect(html).toContain('policy-reports-load-error')
  })
  it('a status answer the cluster now refuses is taken down and told as refused', () => {
    const { html, layer } = open((qc) => { qc.setQueryData(STATUS_KEY, { enabled: true, installed: true }); errored(qc, STATUS_KEY, 403, 'no more') })
    expect(html).toContain('policy-reports-status-refused')
    expect(layer?.data).toMatchObject({ status_refused: 'no more' })
  })

  it('a status read that fails again while its answer is held says so in a line and keeps the page', () => {
    const { html } = open((qc) => { qc.setQueryData(STATUS_KEY, { enabled: true, installed: true }); errored(qc, STATUS_KEY, 502, 'down') })
    expect(html).toContain('refresh-failed')
    expect(html).not.toContain('policy-reports-status-failed')
  })
})
