import { afterEach, describe, expect, it, vi } from 'vitest'

// What each copy of a repeated panel asks, from the context the view page hands it. The page runs in react-dom with a few
// DOM parts (renderTest.ts) on a dashboard the API stand-in gives; the panels and the pickers are replaced by parts that
// record what they were given.

const seen = vi.hoisted(() => ({
  frames: [] as Array<Record<string, unknown>>,
  controls: null as null | Record<string, (...a: unknown[]) => void>,
  cluster: 'kind-a',
  refresh: '30s',
  logs: false,
  entry: '/dashboards/d-1',
  ai: 'off',
  modules: [] as string[],
  empty: false,
  me: { email: 'a@b.c' } as Record<string, unknown>,
  probe: false,
  logsOff: false,
  plan: null as null | { requests: Map<string, unknown> },
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./panels/useNavSources', () => ({ useNavSources: () => ({ offered: [], metrics: false }) }))
vi.mock('./PanelFrame', () => ({ default: (props: Record<string, unknown>) => { seen.frames.push(props); return null } }))
vi.mock('./RefreshControls', () => ({ default: (props: Record<string, (...a: unknown[]) => void>) => { seen.controls = props; return null } }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: () => null }))
vi.mock('./ViewMenu', () => ({ default: () => null }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { children?: unknown }) => props.children ?? null }))
vi.mock('./ExportDialog', () => ({ default: () => null }))
vi.mock('./AlertLaneStrip', () => ({ default: () => null }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: seen.modules, known: true }) }))
vi.mock('./api', () => ({ dashboardsApi: { get: async () => ({ dashboard: dashboard(), visibility: 'shared', owner_user_id: 'u', created_at: '', updated_at: '' }) } }))
vi.mock('@/services/api', () => ({ api: { me: async () => seen.me } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: seen.cluster }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }) }))
vi.mock('./useGrafanaAnnotations', () => import('./noGrafanaAnnotations'))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => seen.ai }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('./useDataProbes', () => ({ useDataProbes: (plan: { requests: Map<string, unknown> }) => { seen.plan = plan; return {} } }))
vi.mock('./useProbeStoresOff', () => ({ useProbeStoresOff: () => ({ logs: seen.logsOff, traces: false }) }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

function dashboard() {
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: 'kind-a' } },
    spec: {
      time: { from: 'now-1h', to: 'now' }, refresh: seen.refresh, variables: [{ name: 'i', kind: 'custom', multi: true, options: ['10.0.0.1:9100', '10.0.0.2:9100'].map((v) => ({ text: v, value: v })), current: { text: ['10.0.0.1:9100', '10.0.0.2:9100'], value: ['10.0.0.1:9100', '10.0.0.2:9100'] } }],
      panels: seen.empty ? {} : {
        p1: seen.probe
          ? { kind: 'timeseries', title: 'CPU', show: { conditions: [{ kind: 'data', hasData: true }] }, queries: [{ refId: 'A', store: 'loki', expr: 'sum(count_over_time({app="x"}[1m]))' }] }
          : { kind: 'timeseries', title: 'CPU', repeat: { variable: 'i', direction: 'h' }, queries: [{ refId: 'A', expr: 'up{instance="$i"} + up{instance=~"$i"}' }] },
        ...(seen.logs ? { p2: { kind: 'logs', title: 'Logs', queries: [{ refId: 'A', expr: '{app="x"}' }] } } : {}),
      },
      layout: { items: seen.empty ? [] : [{ panel: 'p1', x: 0, y: 0, w: 12, h: 6 }, ...(seen.logs ? [{ panel: 'p2', x: 0, y: 6, w: 12, h: 6 }] : [])] },
    },
  }
}

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import DashboardViewPage from './DashboardViewPage'
import { panelRequests } from './queries'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.frames = []
  seen.controls = null
  seen.cluster = 'kind-a'
  seen.refresh = '30s'
  seen.logs = false
  seen.entry = '/dashboards/d-1'
  seen.ai = 'off'
  seen.modules = []
  seen.empty = false
  seen.me = { email: 'a@b.c' }
  seen.probe = false
  seen.logsOff = false
  seen.plan = null
  vi.restoreAllMocks()
})

async function view(client = new QueryClient()) {
  mounted = await mount(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, { initialEntries: [seen.entry] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
  await mounted.settle()
  return { m: mounted, client }
}

describe('a repeated panel', () => {
  it('asks each copy for its own value, as it is after = and escaped after =~', async () => {
    seen.entry = '/dashboards/d-1?var-i=10.0.0.1:9100&var-i=10.0.0.2:9100'
    await view()
    const sent = new Map(seen.frames.map((f) => [f.name, (panelRequests(f.panel as never, { ...(f.ctx as object), widthPx: 600 } as never)[0] as { expr?: string })?.expr]))
    expect([...sent.values()]).toEqual(['1', '2'].map((n) => `up{instance="10.0.0.${n}:9100"} + up{instance=~"10\\\\.0\\\\.0\\\\.${n}:9100"}`))
  })
})
