import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import { refusedDownCache } from '@/services/refusedDown'
import Services from './network/Services'
import GPUPods from './gpu/GPUPods'
import Cost from './Cost'
import { useDashboardQueries } from './dashboard/hooks/useDashboardQueries'
import { useDashboardAIContext } from './dashboard/hooks/useDashboardAIContext'

// A screen that held an answer and then read it again: a refusal (403) leaves it as a first read that was refused, and
// neither a 502 after it nor a read that works says anything else than that read's own word. The reads are made in a
// query cache of the app's kind, so the screens and the floating chat are told what they are told in the browser.

vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10, fit: false }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/services/useKubeWatchList', () => ({ LIST_GATHER_MS: 100, useKubeWatchList: () => {} }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterSettled: () => true }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => undefined, permissions: {}, clusterNamespaces: undefined }) }))
type Layer = { source?: string; summary?: string; data?: Record<string, any> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input && (input.source ?? 'base') === 'base') layers.push(input) } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { layers.length = 0 })

const err = (status: number) => Object.assign(new Error(`s${status}`), { response: { status, data: { detail: `s${status}` } } })
const client = () => new QueryClient({ queryCache: refusedDownCache(), defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
// what a screen's query holds after these reads, in order: a number is a failure's status, anything else an answer
async function reads(qc: QueryClient, key: unknown[], ...answers: unknown[]) {
  for (const a of answers) await qc.fetchQuery({ queryKey: key, staleTime: 0, queryFn: async () => { if (typeof a === 'number') throw err(a); return a } }).catch(() => undefined)
}
const page = (qc: QueryClient, component: unknown) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(component as never)))))
const last = () => layers[layers.length - 1]

const SERVICES = Array.from({ length: 12 }, (_, i) => ({ name: `svc-${i}`, namespace: 'a', type: 'ClusterIP', cluster_ip: '10.0.0.1', ports: [] }))
const GPU = { total_gpu_capacity: 8, total_gpu_allocatable: 8, total_gpu_used: 2, total_gpu_waiting: 0, gpu_nodes: [], gpu_pods: [{ name: 'gp-1', namespace: 'a', status: 'Running', gpu_requested: 2, gpu_vendors: ['nvidia'], created_at: '2026-01-01T00:00:00Z' }], device_plugins: [], vendors: [] }

describe('Services (a list screen)', () => {
  const KEY = ['network', 'services', 'all']
  it.each([[['403 after it was seen', 403]], [['403 then 502', 403, 502]]] as const)('%s: the rows and the chat\'s count are gone', async (c) => {
    const qc = client()
    await reads(qc, KEY, SERVICES, ...c.slice(1))
    const html = page(qc, Services)
    expect(html).not.toContain('svc-3')
    expect(layers.some((l) => /Service: 12/.test(l.summary ?? ''))).toBe(false)
  })
  it('403 then a read that works shows them again', async () => {
    const qc = client()
    await reads(qc, KEY, SERVICES, 403, SERVICES)
    page(qc, Services)
    expect(last()?.summary).toContain('Service: 12')
  })
})

describe('GPU Pods (a GPU screen)', () => {
  it.each([[['403', 403]], [['403 then 502', 403, 502]]] as const)('%s: the pods and the chat\'s count are gone', async (c) => {
    const qc = client()
    await reads(qc, ['gpu', 'dashboard'], GPU, ...c.slice(1))
    const html = page(qc, GPUPods)
    expect(html).not.toContain('gp-1')
    expect(layers.some((l) => /GPU Pod: /.test(l.summary ?? ''))).toBe(false)
  })
  it('403 then a read that works shows them again', async () => {
    const qc = client()
    await reads(qc, ['gpu', 'dashboard'], GPU, 403, GPU)
    expect(page(qc, GPUPods)).toContain('gp-1')
  })
})

describe('Dashboard (/)', () => {
  const read = (qc: QueryClient) => {
    let out: ReturnType<typeof useDashboardQueries> | undefined
    const C = () => {
      out = useDashboardQueries({ selectedResourceType: null, selectedPodStatus: null, isIssuesModalOpen: false, issuesWindowMinutes: null, includeRestartHistory: false, isStorageModalOpen: false, isOptimizationModalOpen: false, optimizationNamespace: 'all', storageActiveTab: 'pvcs', podQuery: { q: '', page: 1 } })
      useDashboardAIContext({ overview: out.overview, overviewError: out.overviewError, nodes: out.nodes, topResources: out.topResources, problemPods: out.problemPods })
      return null
    }
    renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(C)))
    return out!
  }
  const seed = async (qc: QueryClient, ...then: unknown[]) => {
    for (const [key, held] of [
      [['cluster-overview', 'c1'], { node_count: 3, total_pods: 10, pod_status: { Running: 9, Pending: 1 } }],
      [['nodes', 'c1'], [{ name: 'node-a', status: 'Ready' }]],
      [['dashboard-problem-pods', 'c1'], { items: [{ name: 'bad-pod', namespace: 'a', phase: 'Pending', status: 'Pending', restart_count: 0 }], stats: { health: { error: 1 } } }],
    ] as const) await reads(qc, [...key], held, ...then)
  }
  it.each([[[403]], [[403, 502]]] as const)('%j after they were seen: the AI is told refused and no nodes, pods or pod health', async (c) => {
    const qc = client()
    await seed(qc, ...c)
    const r = read(qc)
    expect(r.nodes).toBeUndefined()
    expect(r.problemPods).toBeUndefined()
    const data = last()?.data ?? {}
    expect(JSON.stringify(data)).not.toMatch(/node-a|bad-pod/)
    expect(data.pod_health).toBeUndefined()
    expect(data.nodes).toBeUndefined()
    expect(data.failed_pods).toBeUndefined()
    expect(last()?.summary).toMatch(/permission|refused|forbidden|could not load/i)
  })
  it('a 502 alone keeps what was seen', async () => {
    const qc = client()
    await seed(qc, 502)
    const r = read(qc)
    expect(r.nodes).toHaveLength(1)
    expect(r.overview).toMatchObject({ node_count: 3 })
  })
})

describe('Cost', () => {
  const key = ['cluster', 'cost', '24h', 'namespace']
  const table = { rows: [{ name: 'checkout-svc', namespace: 'shop', kind: 'deployment', total_cost: 12 }], totals: { total_cost: 12 }, currency: 'USD', source: 'proxy' }
  const open = async (...then: unknown[]) => {
    const qc = client()
    await reads(qc, ['cluster', 'cost-status'], { available: true, source: 'proxy' })
    await reads(qc, key, table, ...then)
    return page(qc, Cost)
  }
  it('the table is drawn when it was only read', async () => {
    expect(await open()).toContain('checkout-svc')
  })
  it.each([[[403]], [[403, 502]]] as const)('%j after the table was seen: the table and its chat layer are gone', async (c) => {
    expect(await open(...c)).not.toContain('checkout-svc')
    expect(JSON.stringify(layers.map((l) => l.data))).not.toContain('checkout-svc')
  })
})
