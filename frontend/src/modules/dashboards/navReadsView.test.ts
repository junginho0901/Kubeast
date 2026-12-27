import { afterEach, describe, expect, it, vi } from 'vitest'

// The view page with its real hooks for the data sources (nothing here replaces useObsSources or the page's own hook for
// them) and a real query cache that holds what the console's menu has already read. A dashboard that is only looked at
// reads no Prometheus status and no cluster features of its own, whether its panels are of the console's cluster or of
// another, and opening a value's menu reads nothing either; where the console already holds the status, the menu's
// entries that need Prometheus use it.

const seen = vi.hoisted(() => ({
  featureReads: 0,
  featureFor: [] as string[],
  statusReads: 0,
  current: 'kind-a',
  withLogs: false,
  featuresDown: false,
  sent: [] as unknown[],
  items: null as null | { nav?: Array<{ id: string }> },
}))

const at = Math.floor(Date.now() / 1000)
const answer = { frames: [{ refId: 'A', name: 'a', labels: { pod: 'pod-aaa', namespace: 'ns-a' }, times: [at - 600, at - 300, at - 60], values: [1, 1, 1] }], moreSeries: 0, logs: [], logsTruncated: false }
const features = { prometheus: { enabled: true }, logSearch: { enabled: true, clusters: ['kind-a'], backend: 'loki' }, traceStore: { enabled: true, clusters: ['kind-a'] } }

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./usePanelResult', () => ({ usePanelResult: (requests: unknown) => { seen.sent.push(requests); return { result: answer, loading: false, refreshing: false, unavailable: false } } }))
vi.mock('./WhyEmpty', () => ({ default: () => null }))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('./exemplars', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useExemplars: () => null }))
vi.mock('./panels/ValueMenu', async (importActual) => {
  const { createElement: h } = await import('react')
  return {
    ...(await importActual<Record<string, unknown>>()),
    ValueMenu: (props: { items: typeof seen.items; listTestId?: string }) => { seen.items = props.items; return h('div', { 'data-testid': props.listTestId ?? 'value-menu' }) },
  }
})
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: () => null }))
vi.mock('./ViewMenu', () => ({ default: () => null }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { children?: unknown }) => props.children ?? null }))
vi.mock('./ExportDialog', () => ({ default: () => null }))
vi.mock('./AlertLaneStrip', () => ({ default: () => null }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: ['dashboards'], known: true }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => null, permissions: { 'resource.pod.read': true } }) }))
vi.mock('./api', () => ({
  dashboardsApi: { get: async () => ({ dashboard: dashboard(), visibility: 'shared', owner_user_id: 'u', created_at: '', updated_at: '' }) },
  // every read hangs but the one a filtered panel waits for: the log store's stream labels (useFilterLabels)
  queryApi: new Proxy({}, { get: (_, name) => (name === 'logLabels' ? async () => ({ values: ['app', 'namespace', 'k8s_namespace_name'] }) : () => new Promise(() => {})) }),
  QUERY_BASE: '/obs',
}))
vi.mock('@/services/api', () => ({
  isForbiddenError: () => false,
  api: {
    me: async () => ({ email: 'a@b.c' }),
    getClusterFeatures: async (other?: string) => { seen.featureReads++; seen.featureFor.push(other ?? 'console'); if (seen.featuresDown) throw new Error('503'); return features },
    getPrometheusStatus: async () => { seen.statusReads++; return { available: true } },
  },
}))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: seen.current }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }), useClusterSettled: () => true }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => 'off' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

function dashboard() {
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: 'kind-a' } },
    spec: {
      time: { from: 'now-1h', to: 'now' }, refresh: '', variables: [],
      panels: { h: { kind: 'heatmap', title: 'H', queries: [{ refId: 'A', expr: 'up_x', store: 'prometheus' }] }, ...(seen.withLogs ? { l: { kind: 'logs', title: 'L', queries: [{ refId: 'A', expr: '{app="a"}', store: 'loki' }] } } : {}) },
      layout: { items: [{ panel: 'h', x: 0, y: 0, w: 12, h: 6 }, ...(seen.withLogs ? [{ panel: 'l', x: 12, y: 0, w: 12, h: 6 }] : [])] },
    },
  }
}

import { createElement, act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import DashboardViewPage from './DashboardViewPage'

let mounted: Mounted | null = null
let lastClient: QueryClient | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.featureReads = 0
  seen.featureFor = []
  seen.statusReads = 0
  seen.current = 'kind-a'
  seen.items = null
  seen.withLogs = false
  seen.featuresDown = false
  seen.sent = []
  vi.restoreAllMocks()
})

// the console's own reads, as the menu left them: the status five minutes old (past its minute), the features fresh
async function view(held: { status: boolean; features: boolean }, address = '/dashboards/d-1', answered: object = features) {
  const client = new QueryClient()
  lastClient = client
  if (held.features) client.setQueryData(['cluster-features', 'kind-a'], answered)
  if (held.status) client.setQueryData(['obs-prometheus-status', 'kind-a'], { available: true }, { updatedAt: Date.now() - 5 * 60_000 })
  mounted = await mount(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, { initialEntries: [address] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
  await mounted.settle()
  return mounted
}

const navIds = (): string[] => (seen.items?.nav ?? []).map((n) => n.id)

const clickCell = async (m: Mounted) => {
  const e = { currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }), setPointerCapture() {} }, pointerId: 1, clientX: 1, clientY: 1, button: 0 }
  const area = m.find('heatmap-area')
  await act(async () => { (m.props(area).onPointerDown as (ev: unknown) => void)(e) })
  await act(async () => { (m.props(area).onPointerUp as (ev: unknown) => void)(e) })
}

describe('a dashboard that is only looked at reads no data source of its own', () => {
  it('opening it reads no Prometheus status and no features, with the console holding an old status', async () => {
    await view({ status: true, features: true })
    expect([seen.featureReads, seen.statusReads]).toEqual([0, 0])
  })

  it('opening a value\'s menu reads nothing either, and uses the status the console holds', async () => {
    const m = await view({ status: true, features: true })
    await clickCell(m)
    expect(seen.items).not.toBeNull()
    expect((seen.items?.nav ?? []).map((n) => n.id)).toEqual(['logs', 'traces', 'breakdown'])
    expect([seen.featureReads, seen.statusReads]).toEqual([0, 0])
  })

  it('with no status held it has no entry that needs Prometheus and still reads nothing', async () => {
    const m = await view({ status: false, features: true })
    await clickCell(m)
    expect(seen.items).not.toBeNull()
    expect((seen.items?.nav ?? []).map((n) => n.id)).toEqual(['logs', 'traces'])
    expect([seen.featureReads, seen.statusReads]).toEqual([0, 0])
  })

  it('a status that lands after the page was drawn shows the Prometheus entries, and a failed read of it takes them away, without a read of its own', async () => {
    const m = await view({ status: false, features: true })
    await act(async () => { lastClient?.setQueryData(['obs-prometheus-status', 'kind-a'], { available: true }) })
    await m.settle()
    await clickCell(m)
    expect((seen.items?.nav ?? []).map((n) => n.id)).toEqual(['logs', 'traces', 'breakdown'])
    await act(async () => { lastClient?.getQueryCache().find({ queryKey: ['obs-prometheus-status', 'kind-a'] })?.setState({ status: 'error', error: new Error('down'), fetchStatus: 'idle' }) })
    await m.settle()
    seen.items = null
    await clickCell(m)
    expect(navIds()).toEqual(['logs', 'traces'])
    expect(seen.statusReads).toBe(0)
  })

  it('a dashboard of another cluster than the console\'s reads nothing of the console\'s cluster for its entries', async () => {
    seen.current = 'kind-b'
    const m = await view({ status: false, features: false })
    await clickCell(m)
    expect(seen.items?.nav ?? []).toEqual([])
    // the panel frames read their own cluster's features as before; nothing reads the console's cluster, nor its status
    expect(seen.featureFor).not.toContain('console')
    expect(seen.statusReads).toBe(0)
  })

  it('writes the log queries with the label names the features say: the filter a Loki panel sends, and the entry to the logs', async () => {
    seen.withLogs = true
    const named = { ...features, logSearch: { ...features.logSearch, labels: { namespace: 'k8s_namespace_name', pod: 'k8s_pod_name', container: 'k8s_container_name' } } }
    const m = await view({ status: true, features: true }, `/dashboards/d-1?filter=${encodeURIComponent('namespace|=|apps')}`, named)
    expect(JSON.stringify(seen.sent)).toContain(JSON.stringify('{app="a",k8s_namespace_name="apps"}'))
    await clickCell(m)
    const logs = (seen.items?.nav ?? []).find((n) => n.id === 'logs') as { href?: string } | undefined
    expect(new URL(logs?.href ?? '', 'https://console.invalid').searchParams.get('expr')).toContain('k8s_pod_name="pod-aaa"')
    expect(seen.featureReads).toBe(0)
  })

  it('keeps the label names it was told when a later read of the features fails', async () => {
    seen.withLogs = true
    const named = { ...features, logSearch: { ...features.logSearch, labels: { namespace: 'k8s_namespace_name', pod: 'k8s_pod_name', container: 'k8s_container_name' } } }
    await view({ status: true, features: true }, `/dashboards/d-1?filter=${encodeURIComponent('namespace|=|apps')}`, named)
    seen.featuresDown = true
    lastClient?.setDefaultOptions({ queries: { retry: false } })
    seen.sent = []
    await act(async () => { await lastClient?.refetchQueries({ queryKey: ['cluster-features', 'kind-a'] }) })
    await mounted!.settle()
    expect(lastClient?.getQueryState(['cluster-features', 'kind-a'])?.status).toBe('error')
    const logReads = seen.sent.map((r) => JSON.stringify(r)).filter((r) => r.includes('app=\\"a\\"'))
    expect(logReads.length).toBeGreaterThan(0)
    expect(logReads.at(-1)).toContain(JSON.stringify('{app="a",k8s_namespace_name="apps"}'))
  }, 30_000)

  // every reader of the features on the page holds a function to read them with, whichever rendered last
  it('the whole page can read the features again', async () => {
    await view({ status: true, features: true })
    await act(async () => { await lastClient?.refetchQueries({ queryKey: ['cluster-features', 'kind-a'] }) })
    expect(lastClient?.getQueryState(['cluster-features', 'kind-a'])?.status).toBe('success')
    expect(seen.featureReads).toBeGreaterThan(0)
  })
})
