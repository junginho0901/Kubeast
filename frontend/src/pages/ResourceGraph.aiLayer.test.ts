import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'

// What the Resource Graph tells the floating chat when its first read was refused or did not answer.

type Layer = { source?: string; summary?: string; data?: Record<string, any> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input && (input.source ?? 'base') === 'base') layers.push(input) } }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {}, target: null }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => false }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }) }))
vi.mock('./resource-graph/useResourceGraphLayout', () => ({
  useResourceGraphLayout: () => ({ nodes: [], edges: [], laidNodes: [], laidEdges: [], onNodesChange: () => {}, onEdgesChange: () => {}, layoutReady: true, selfLoops: [], routed: false, shown: { nodes: 0, edges: 0 } }),
}))
import ResourceGraph from './ResourceGraph'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { layers.length = 0 })

const KEY = ['resource-graph', ['default'], true, 'none', []]
const open = (status: number, detail: string) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  qc.setQueryData(['namespaces'], [{ name: 'default' }])
  const q = qc.getQueryCache().build(qc, { queryKey: KEY })
  q.setState({ ...q.state, status: 'error', error: Object.assign(new Error(detail), { response: { status, data: { detail } } }) as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
  const html = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/cluster/resource-graph?namespace=default'] }, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(ResourceGraph)))))
  return { html, layer: layers[layers.length - 1] }
}

describe('Resource Graph without a graph, told to the floating chat', () => {
  it('says a read that did not answer failed, with its reason', () => {
    const { html, layer } = open(502, 'the cluster did not answer')
    expect(html).toContain('data-testid="resource-graph-error"')
    expect(layer?.data?.graph_failed).toEqual({ status: 502, reason: 'the cluster did not answer' })
  })
  it('says a refused read was refused', () => {
    const { html, layer } = open(403, 'forbidden')
    expect(html).toContain('data-testid="resource-graph-refused"')
    expect(layer?.data?.graph_refused).toBe('forbidden')
  })
})
