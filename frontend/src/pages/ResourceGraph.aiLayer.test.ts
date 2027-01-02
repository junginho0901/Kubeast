import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '../i18n/locales/en.json'
import ResourceGraph from './ResourceGraph'
import { enforceTokenBudget } from '@/utils/aiContext/tokenBudget'

// The floating chat is told what the page's notice says: a kind the user may not list is not a kind that has no objects.

type Layer = { summary?: string; data?: Record<string, unknown> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input) layers.push(input) } }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: {} }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => false }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {}, target: null }) }))
vi.mock('@/components/resource-detail/NetworkPolicyCheckModal', () => ({ default: () => null }))
vi.mock('@xyflow/react', () => ({
  ReactFlow: () => null, Controls: () => null, Background: () => null, MiniMap: () => null, BackgroundVariant: { Dots: 'dots' },
  Handle: () => null, Position: {}, BaseEdge: () => null, EdgeLabelRenderer: () => null,
}))
vi.mock('./resource-graph/useResourceGraphLayout', () => ({
  useResourceGraphLayout: () => ({ nodes: [], edges: [], onNodesChange: () => {}, onEdgesChange: () => {}, layoutReady: true, selfLoops: [], routed: false, shown: { nodes: 1, edges: 0 } }),
}))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({
    lng: 'en', fallbackLng: 'en', ns: ['translation'], defaultNS: 'translation',
    resources: { en: { translation: en } }, interpolation: { escapeValue: false },
  })
})
beforeEach(() => { layers.length = 0 })

function open(graph: unknown, namespaces = ['default']): Layer {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  client.setQueryData(['namespaces'], namespaces.map((name) => ({ name })))
  client.setQueryData(['resource-graph', namespaces, true, 'none', []], graph)
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client },
    createElement(MemoryRouter, { initialEntries: [`/?namespace=${namespaces.join(',')}`] }, createElement(ResourceGraph)))))
  return layers[layers.length - 1]
}

const node = { id: 'Pod/default/a', kind: 'Pod', name: 'a', namespace: 'default', status: 'Running', health: 'ok' }

describe('ResourceGraph floating chat layer', () => {
  it('names the kinds the cluster refuses the user, in its data and its summary', () => {
    const layer = open({ nodes: [node], edges: [], forbidden_kinds: ['Secret', 'Role'] })
    expect(layer.data?.forbidden_kinds).toEqual(['Secret', 'Role'])
    expect(layer.summary).toContain('Secret, Role')
  })

  it('keeps the counts and the refused kinds within the summary limit however many namespaces', () => {
    const names = Array.from({ length: 30 }, (_, i) => `team-checkout-prod-${String(i).padStart(2, '0')}`)
    const layer = enforceTokenBudget(open({ nodes: [node], edges: [], forbidden_kinds: ['Secret', 'Role'] }, names) as never)
    expect(layer.summary).toContain('30 namespaces')
    expect(layer.summary).toContain('kinds without permission to view: Secret, Role')
    expect((layer.data?.filters as { namespaces: string[] }).namespaces).toEqual(names)
  })

  it('names a few chosen namespaces in the summary', () => {
    expect(open({ nodes: [node], edges: [] }, ['team-a', 'team-b']).summary).toContain('resource graph · team-a, team-b ·')
  })

  it('says nothing about refused kinds when there are none', () => {
    const layer = open({ nodes: [node], edges: [] })
    expect(layer.data?.forbidden_kinds).toBeUndefined()
    expect(layer.summary).not.toContain('권한')
  })

  it('a graph that could not be read is told as the page tells it, with the status and reason', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
    client.setQueryData(['namespaces'], [{ name: 'default' }])
    const key = ['resource-graph', ['default'], true, 'none', []]
    const q = client.getQueryCache().build(client, { queryKey: key })
    q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status: 500, data: { detail: 'graph timed out' } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client },
      createElement(MemoryRouter, null, createElement(ResourceGraph)))))
    const layer = layers[layers.length - 1]
    expect(html).toContain('Could not load Resource Graph (server error 500): graph timed out')
    expect(layer.summary).toContain('Could not load Resource Graph (server error 500): graph timed out')
    expect(layer.data).toMatchObject({ failed: { status: 500, reason: 'graph timed out' } })
  })

  it('a namespace list that could not be read is said on the page and told, not left as an empty start page', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
    const q = client.getQueryCache().build(client, { queryKey: ['namespaces'] })
    q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status: 500, data: { detail: 'namespaces timed out' } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client },
      createElement(MemoryRouter, null, createElement(ResourceGraph)))))
    const layer = layers[layers.length - 1]
    expect(html).toContain('data-testid="resource-graph-namespaces-failed"')
    expect(html).toContain('Could not read the list: namespaces timed out')
    expect(layer.data).toMatchObject({ namespaces_failed: { status: 500, reason: 'namespaces timed out' } })
  })

  it('a namespace list that was refused is the banner\'s to say, not a failed read', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
    const q = client.getQueryCache().build(client, { queryKey: ['namespaces'] })
    q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status: 403, data: { detail: 'no' } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
    const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client },
      createElement(MemoryRouter, null, createElement(ResourceGraph)))))
    expect(html).not.toContain('resource-graph-namespaces-failed')
  })
})

// A first read that was refused or did not answer is told as that, with its reason, not as a graph with nothing in it.
function openFailed(status: number, detail: string): { html: string; layer: Layer } {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  client.setQueryData(['namespaces'], [{ name: 'default' }])
  const q = client.getQueryCache().build(client, { queryKey: ['resource-graph', ['default'], true, 'none', []] })
  q.setState({ ...q.state, status: 'error', error: Object.assign(new Error(detail), { response: { status, data: { detail } } }) as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
  const html = renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client },
    createElement(MemoryRouter, null, createElement(ResourceGraph)))))
  return { html, layer: layers[layers.length - 1] }
}

describe('ResourceGraph without a graph, told to the floating chat', () => {
  it('says a read that did not answer failed, with its reason', () => {
    const { html, layer } = openFailed(502, 'the cluster did not answer')
    expect(html).toContain('data-testid="resource-graph-error"')
    expect(layer?.data?.failed).toEqual({ status: 502, reason: 'the cluster did not answer' })
  })
  it('says a refused read was refused', () => {
    const { html, layer } = openFailed(403, 'forbidden')
    expect(html).toContain('data-testid="resource-graph-refused"')
    expect(html).toContain('You do not have permission to view Resource Graph in this cluster.')
    expect(layer?.summary).toContain('You do not have permission to view Resource Graph')
    expect(layer?.data?.refused).toBe('forbidden')
  })
})
