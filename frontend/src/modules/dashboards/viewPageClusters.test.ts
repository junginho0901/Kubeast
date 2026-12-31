import { afterEach, describe, expect, it, vi } from 'vitest'

// The line of the view page that holds a dashboard of several clusters to its shortest refresh: the clusters read and
// what the cluster's features say reach the refresh the panels are given. The page runs in react-dom with a few DOM
// parts (renderTest.ts) on a dashboard the API stand-in gives, as viewPageRender.test.ts has it.

const seen = vi.hoisted(() => ({
  frames: [] as Array<Record<string, unknown>>,
  layers: [] as Array<{ data?: Record<string, unknown> } | null>,
  explained: null as null | { panel: { queries: Array<Record<string, unknown>> } },
  fit: [] as Array<{ id: string; onRows: (id: string, rows: number | undefined) => void }>,
  entry: '/dashboards/d-1',
  refresh: '10s',
  features: undefined as undefined | Record<string, unknown>,
  repeat: false,
  clusters: ['kind-a', 'kind-b'],
  time: { from: 'now-1h', to: 'now' },
  // a query variable on the dashboard; kind-b answers its reads with the gateway's 504 after 15 s
  queried: false,
  asked: [] as string[],
}))

vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  queryApi: {
    labels: (cluster: string) => {
      seen.asked.push(cluster)
      return cluster === 'kind-b'
        ? new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('gateway'), { response: { status: 504 } })), 15_000))
        : Promise.resolve({ values: ['api'] })
    },
  },
  dashboardsApi: { get: async () => ({ dashboard: dashboard(), visibility: 'shared', owner_user_id: 'u', created_at: '', updated_at: '' }) },
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./panels/useNavSources', () => ({ useNavSources: () => ({ offered: [], metrics: false }) }))
// a panel that holds two reads on the screen, as the floor counts them
vi.mock('./PanelFrame', async () => {
  const { useQueries } = await import('@tanstack/react-query')
  const { requestKey } = await import('./queries')
  const reads = ['a', 'b'].map((expr) => ({ queryKey: requestKey({ kind: 'prometheus', refId: 'A', cluster: 'kind-a', expr, instant: true, start: 1, end: 2, step: 15, interval: '15s' }), queryFn: async () => 1 }))
  function Frame(props: Record<string, unknown>) { useQueries({ queries: reads }); seen.frames.push(props); return null }
  return { default: Frame }
})
vi.mock('./FitHeight', () => ({ default: (props: { id: string; onRows: (id: string, rows: number | undefined) => void; children?: unknown }) => { seen.fit.push(props); return props.children ?? null } }))
vi.mock('./ai/ViewAssist', () => ({ default: (props: { input: { panel: { queries: Array<Record<string, unknown>> } } }) => { seen.explained = props.input; return null } }))
vi.mock('./ai/useViewAssist', () => ({ useViewAssistAccess: () => ({ explain: true, fix: false }) }))
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: () => null }))
vi.mock('./ViewMenu', () => ({ default: () => null }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { children?: unknown }) => props.children ?? null }))
vi.mock('./ExportDialog', () => ({ default: () => null }))
vi.mock('./AlertLaneStrip', () => ({ default: () => null }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: [], known: true }) }))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ email: 'a@b.c' }) } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: list, isFetched: true }) }))
vi.mock('./useGrafanaAnnotations', () => import('./noGrafanaAnnotations'))
const list = [{ id: 'kind-a', display_name: 'A' }, { id: 'kind-b', display_name: 'B' }]
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: seen.features }), useAIState: () => 'off' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (layer: { data?: Record<string, unknown> } | null) => { seen.layers.push(layer) } }))
vi.mock('./useDataProbes', () => ({ useDataProbes: () => ({}) }))
vi.mock('./useProbeStoresOff', () => ({ useProbeStoresOff: () => ({ logs: false, traces: false }) }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

function dashboard() {
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: '*' } },
    spec: {
      time: seen.time, refresh: seen.refresh,
      variables: [
        { name: 'cluster', kind: 'cluster', multi: true, current: { value: seen.clusters } },
        ...(seen.queried ? [{ name: 'job', kind: 'query', query: { fn: 'label_values', label: 'job' } }, { name: 'pod', kind: 'query', query: { fn: 'label_values', label: 'pod' } }] : []),
      ],
      panels: { p1: { kind: 'timeseries', title: 'Up', ...(seen.repeat ? { repeat: { variable: 'cluster' } } : {}), queries: [{ refId: 'A', expr: 'up' }] } },
      layout: { items: [{ panel: 'p1', x: 0, y: 0, w: 12, h: 6 }] },
    },
  }
}

import { act, createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { queryDefaults } from '@/services/queryDefaults'
import { mount, type Mounted } from './renderTest'
import DashboardViewPage from './DashboardViewPage'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  Object.assign(seen, { frames: [], features: undefined, clusters: ['kind-a', 'kind-b'], repeat: false, queried: false, asked: [] })
  vi.useRealTimers()
})

// the refresh the last panel frame was given, in seconds, once the variables are read
async function refreshGiven() {
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: ['/dashboards/d-1'] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
  for (let i = 0; i < 3; i++) await act(async () => { await mounted!.settle() })
  const frame = seen.frames[seen.frames.length - 1] as { ctx: { refreshMs: number; clusters?: unknown[] } }
  return { seconds: frame.ctx.refreshMs / 1000, clusters: frame.ctx.clusters?.length ?? 1 }
}

describe('the shortest refresh of a dashboard of several clusters', () => {
  it('is 30 seconds where the features did not say the reads a minute', async () => {
    expect(await refreshGiven()).toEqual({ seconds: 30, clusters: 2 })
  })

  it('comes from the reads a minute the features name', async () => {
    seen.features = { multiCluster: { maxClustersPerPanel: 10, perPersonPerMinute: 2 } }
    // two reads at 3/4 of 2 a minute
    expect(await refreshGiven()).toEqual({ seconds: 80, clusters: 2 })
  })

  it('leaves a dashboard reading one cluster at its own', async () => {
    seen.clusters = ['kind-a']
    expect(await refreshGiven()).toEqual({ seconds: 10, clusters: 1 })
  })

  it('repeats over the clusters that are read alone, with a limit of one too', async () => {
    seen.repeat = true
    seen.features = { multiCluster: { maxClustersPerPanel: 1 } }
    await refreshGiven()
    const names = (seen.frames as Array<{ name: string; ctx: { cluster: string } }>).map((f) => f.ctx.cluster)
    expect([...new Set(names)]).toEqual(['kind-a'])
    expect(new Set((seen.frames as Array<{ name: string }>).map((f) => f.name)).size).toBe(1)
  })
})

describe('the variables of a dashboard with a cluster that does not answer', () => {
  it('lets it go after one timed out read, about 15 s, and draws', async () => {
    seen.queried = true
    vi.useFakeTimers()
    // the app's own defaults: a failed read is tried once more unless the fetch says otherwise
    mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient({ defaultOptions: { queries: queryDefaults } }) }, createElement(MemoryRouter, { initialEntries: ['/dashboards/d-1'] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000) })
    expect(seen.frames.length).toBeGreaterThan(0)
    expect(seen.asked).toEqual(['kind-a', 'kind-b', 'kind-a'])
  })
})
