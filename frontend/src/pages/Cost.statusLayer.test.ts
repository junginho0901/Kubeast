import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import Cost from './Cost'

// The read that finds OpenCost: a cluster without it says so, and a read that did not answer says that (never "not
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

const STATUS_KEY = ['cluster', 'cost-status']
function open(status: (qc: QueryClient) => void): { html: string; layer: Layer | undefined } {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  status(qc)
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(Cost)))))
  return { html, layer: layers[layers.length - 1] }
}
const fail = (status: number, detail: string) => (qc: QueryClient) => {
  const q = qc.getQueryCache().build(qc, { queryKey: STATUS_KEY })
  q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status, data: { detail } }, message: `Request failed with status code ${status}` } as never })
}

describe('Cost status layer', () => {
  it('a cluster without it says so, on screen and to the chat', () => {
    const { html, layer } = open((qc) => qc.setQueryData(STATUS_KEY, { available: false, message: 'none here' }))
    expect(html).toContain('cost-not-installed')
    expect(layer?.summary).toContain('was not found')
    expect(layer?.data).toMatchObject({ not_found: 'opencost' })
  })

  it('cost turned off says that, not that OpenCost was not found', () => {
    const { html, layer } = open((qc) => qc.setQueryData(STATUS_KEY, { available: false, source: 'none', disabled: true, message: 'x' }))
    expect(html).toContain('cost-disabled')
    expect(html).not.toContain('cost-not-installed')
    expect(layer?.data).toMatchObject({ cost_disabled: true })
  })

  it('a refused read says refused with its reason, not "not installed"', () => {
    const { html, layer } = open(fail(403, 'no way'))
    expect(html).toContain('cost-status-refused')
    expect(html).not.toContain('cost-not-installed')
    expect(layer?.data).toMatchObject({ status_refused: 'no way' })
  })

  it('a failed read says failed with its reason, not "not installed"', () => {
    const { html, layer } = open(fail(502, 'upstream down'))
    expect(html).toContain('cost-status-failed')
    expect(html).not.toContain('cost-not-installed')
    expect(layer?.data).toMatchObject({ status_failed: { status: 502, reason: 'upstream down' } })
  })

  it('a read again that fails while the last answer is held keeps the page and says nothing of the status', () => {
    const { html } = open((qc) => {
      qc.setQueryData(STATUS_KEY, { available: true, source: 'proxy' })
      const q = qc.getQueryCache().build(qc, { queryKey: STATUS_KEY })
      q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status: 502, data: { detail: 'upstream down' } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
    })
    expect(html).not.toContain('cost-status-failed')
    expect(html).not.toContain('cost-status-refused')
  })

  it('a search that could not look is told as such, with its reason, never "not installed"', () => {
    const { html, layer } = open((qc) => qc.setQueryData(STATUS_KEY, { available: false, source: 'none', check_failed: true, refused: false, reason: 'list Services: timeout', message: 'x' }))
    expect(html).toContain('cost-status-failed')
    expect(html).not.toContain('cost-not-installed')
    expect(layer?.data).toMatchObject({ status_failed: { reason: 'list Services: timeout' } })
  })

  it('a search the cluster refused says refused', () => {
    const { html, layer } = open((qc) => qc.setQueryData(STATUS_KEY, { available: false, source: 'none', check_failed: true, refused: true, reason: 'services is forbidden', message: 'x' }))
    expect(html).toContain('cost-status-refused')
    expect(layer?.data).toMatchObject({ status_refused: 'services is forbidden' })
    expect(html).toContain('refused the console&#x27;s read account')
    expect(layer?.summary).toContain("console's read account")
  })
  const heldFailure = (qc: QueryClient, key: unknown[]) => {
    const q = qc.getQueryCache().build(qc, { queryKey: key })
    q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status: 502, data: { detail: 'upstream down' } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
  }

  it('a card that says OpenCost is absent stays when a read again fails while that answer is held', () => {
    const { html, layer } = open((qc) => { qc.setQueryData(STATUS_KEY, { available: false, message: 'none here' }); heldFailure(qc, STATUS_KEY) })
    expect(html).toContain('cost-not-installed')
    expect(html).toContain('refresh-failed')
    expect(layer?.data).toMatchObject({ not_found: 'opencost' })
  })

  it('a search that could not look keeps the table already read and says so in a failure line', () => {
    const { html, layer } = open((qc) => {
      qc.setQueryData(STATUS_KEY, { available: false, source: 'none', check_failed: true, refused: false, reason: 'list Services: timeout', message: 'x' })
      qc.setQueryData(['cluster', 'cost', '24h', 'namespace'], { rows: [], totals: { total_cost: 1 }, currency: 'USD', source: 'proxy' })
    })
    expect(html).not.toContain('cost-status-failed')
    expect(html).toContain('refresh-failed')
    expect(html).toContain('list Services: timeout')
    expect(layer?.summary).toContain('Cost by namespace')
  })
  const COST_KEY = ['cluster', 'cost', '24h', 'namespace']
  const costFailed = (qc: QueryClient) => {
    const q = qc.getQueryCache().build(qc, { queryKey: COST_KEY })
    q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status: 502, data: { detail: 'opencost down' } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
  }

  it('a table that could not be read says so in its row', () => {
    const { html } = open((qc) => { qc.setQueryData(STATUS_KEY, { available: true, source: 'proxy' }); costFailed(qc) })
    expect(html).toContain('cost-load-error')
  })

  it('a table read again that failed keeps its rows and says so in a failure line, not a row', () => {
    const { html } = open((qc) => {
      qc.setQueryData(STATUS_KEY, { available: true, source: 'proxy' })
      qc.setQueryData(COST_KEY, { rows: [], totals: { total_cost: 1 }, currency: 'USD', source: 'proxy' })
      costFailed(qc)
    })
    expect(html).not.toContain('cost-load-error')
    expect(html).toContain('refresh-failed')
  })
  it('a status answer the cluster now refuses is taken down and told as refused, on screen and to the chat', () => {
    const { html, layer } = open((qc) => {
      qc.setQueryData(STATUS_KEY, { available: true, source: 'proxy' })
      const q = qc.getQueryCache().build(qc, { queryKey: STATUS_KEY })
      q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status: 403, data: { detail: 'no more' } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
    })
    expect(html).toContain('cost-status-refused')
    expect(layer?.data).toMatchObject({ status_refused: 'no more' })
  })

  it('a cost table the cluster now refuses is taken down and told, not held as current', () => {
    const { html, layer } = open((qc) => {
      qc.setQueryData(STATUS_KEY, { available: true, source: 'proxy' })
      qc.setQueryData(['cluster', 'cost', '24h', 'namespace'], { rows: [], totals: { total_cost: 1 }, currency: 'USD', source: 'proxy' })
      const q = qc.getQueryCache().build(qc, { queryKey: ['cluster', 'cost', '24h', 'namespace'] })
      q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status: 403, data: { detail: 'no more' } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
    })
    expect(html).toContain('cost-load-error')
    expect(layer?.summary).not.toContain('Cost by namespace')
    expect(layer?.data).toMatchObject({ refused: 'no more' })
  })
})
