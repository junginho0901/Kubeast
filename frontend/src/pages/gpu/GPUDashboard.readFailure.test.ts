import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import GPUDashboard from './GPUDashboard'

// The dashboard that could not be read says so to the floating chat in the page's words, with the reason.

vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
type Layer = { source?: string; summary?: string; data?: Record<string, any> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input) layers.push(input) } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { layers.length = 0 })

function open(status: number, detail: string, code?: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  const key = ['gpu', 'dashboard', 'dra-publication']
  const q = qc.getQueryCache().build(qc, { queryKey: key })
  q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status, data: { detail, code } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
  const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(GPUDashboard)))))
  return { html, layer: layers.filter((l) => (l.source ?? 'base') === 'base').at(-1) }
}

describe('GPU Dashboard read failure layer', () => {
  it('a failed read says what the page says and why', () => {
    const { html, layer } = open(500, 'nodes timed out')
    expect(html).toContain('Could not load GPU data')
    expect(layer?.summary).toContain('Could not load GPU data')
    expect(layer?.data).toMatchObject({ failed: { status: 500, reason: 'nodes timed out' } })
  })

  it('a cluster that refused the credentials says that, not that it may be unreachable', () => {
    const detail = 'Cluster c refused the credentials.'
    const { html, layer } = open(502, detail, 'cluster_credentials_refused')
    expect(html).toContain(detail)
    expect(html).not.toContain('temporarily unreachable')
    expect(layer?.summary).toBe(detail)
  })

  it('a refusal says refused', () => {
    const { html, layer } = open(403, 'nodes is forbidden')
    expect(html).toContain('gpu-dashboard-forbidden')
    expect(layer?.summary).toContain('permission to view')
    expect(layer?.data).toMatchObject({ refused: 'nodes is forbidden' })
  })
  it('a read again that fails keeps the numbers read, with a failure line and a layer of the numbers', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
    const key = ['gpu', 'dashboard', 'dra-publication']
    qc.setQueryData(key, { total_gpu_capacity: 4, total_gpu_allocatable: 4, total_gpu_used: 1, total_gpu_waiting: 0, gpu_nodes: [], gpu_pods: [], device_plugins: [], vendors: [] })
    const q = qc.getQueryCache().build(qc, { queryKey: key })
    q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status: 502, data: { detail: 'cluster unreachable' } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
    layers.length = 0
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(GPUDashboard)))))
    expect(html).not.toContain('Could not load GPU data')
    expect(html).toContain('refresh-failed')
    expect(html).toContain('cluster unreachable')
    expect(layers.some((l) => (l.source ?? 'base') === 'base' && l.summary?.includes('GPU 1/4'))).toBe(true)
    expect(layers.some((l) => l.source === 'RefreshFailure' && l.data?.reason === 'cluster unreachable')).toBe(true)
  })
  it('a read again that fails after an answer with no GPUs says so under the empty text, and tells the chat', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
    const key = ['gpu', 'dashboard', 'dra-publication']
    qc.setQueryData(key, { total_gpu_capacity: 0, total_gpu_allocatable: 0, total_gpu_used: 0, total_gpu_waiting: 0, gpu_nodes: [], gpu_pods: [], device_plugins: [], vendors: [] })
    const q = qc.getQueryCache().build(qc, { queryKey: key })
    q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status: 500, data: { detail: 'gpu read failed' } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
    layers.length = 0
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(GPUDashboard)))))
    expect(html).toContain('No GPU resources detected')
    expect(html).toContain('data-testid="refresh-failed"')
    expect(html).toContain('gpu read failed')
    expect(layers.some((l) => l.source === 'RefreshFailure' && l.data?.reason === 'gpu read failed')).toBe(true)
  })
  it.each([
    ['not ready on its nodes', 2, false],
    ['with no node to run on', 0, true],
  ])('0 GPUs with a device plugin %s', (_what, desired, empty) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
    qc.setQueryData(['gpu', 'dashboard', 'dra-publication'], { total_gpu_capacity: 0, total_gpu_allocatable: 0, total_gpu_used: 0, total_gpu_waiting: 0, gpu_nodes: [], gpu_pods: [], device_plugins: [{ vendor: 'NVIDIA', found: true, ready: 0, desired }], vendors: [] })
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(GPUDashboard)))))
    expect(html.includes('No GPU resources detected')).toBe(empty)
  })
  it('numbers the cluster now refuses are taken down and told as refused', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
    const key = ['gpu', 'dashboard', 'dra-publication']
    qc.setQueryData(key, { total_gpu_capacity: 4, total_gpu_allocatable: 4, total_gpu_used: 1, total_gpu_waiting: 0, gpu_nodes: [], gpu_pods: [], device_plugins: [], vendors: [] })
    const q = qc.getQueryCache().build(qc, { queryKey: key })
    q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status: 403, data: { detail: 'no more' } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
    layers.length = 0
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(GPUDashboard)))))
    expect(html).toContain('gpu-dashboard-forbidden')
    expect(layers.filter((l) => (l.source ?? 'base') === 'base').at(-1)?.data).toMatchObject({ refused: 'no more' })
  })
})
