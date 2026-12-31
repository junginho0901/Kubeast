import { afterEach, describe, expect, it, vi } from 'vitest'

// What the view page itself writes with the filters' names: the read a data condition asks and the panels a question
// chip hands the AI. The panels, the probes and the chips are replaced; the label reads are the page's own.

const seen = vi.hoisted(() => ({
  plans: [] as Array<{ requests: Map<string, { expr: string }> }>,
  ask: null as null | ((q: string) => unknown),
  parts: [] as Array<{ ctx: { filterLabels?: { metricsLack: Map<string, Set<string>> } } }>,
  metrics: vi.fn(),
  logs: vi.fn(),
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./panels/useNavSources', () => ({ useNavSources: () => ({ offered: [], metrics: false }) }))
vi.mock('./PanelFrame', () => ({ default: () => null }))
vi.mock('./ai/useViewAssist', () => ({ useViewAssistAccess: () => ({ explain: true, fix: false }) }))
vi.mock('./ai/QuestionChips', () => ({ default: (props: { ask: (q: string) => unknown }) => { seen.ask = props.ask; return null } }))
vi.mock('./ai/questionScope', () => ({ questionScope: (input: { parts: typeof seen.parts }) => { seen.parts = input.parts; return null } }))
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: () => null }))
vi.mock('./ViewMenu', () => ({ default: () => null }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { children?: unknown }) => props.children ?? null }))
vi.mock('./ExportDialog', () => ({ default: () => null }))
vi.mock('./AlertLaneStrip', () => ({ default: () => null }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: [], known: true }) }))
vi.mock('./screenHooks', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), usePageVisible: () => true }))
vi.mock('./api', () => ({
  dashboardsApi: { get: async () => ({ dashboard: dashboard(), visibility: 'shared', owner_user_id: 'u', created_at: '', updated_at: '' }) },
  queryApi: { labels: seen.metrics, logLabels: seen.logs },
}))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ email: 'a@b.c' }) } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }) }))
vi.mock('./useGrafanaAnnotations', () => import('./noGrafanaAnnotations'))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => 'off' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('./useDataProbes', () => ({ useDataProbes: (plan: (typeof seen.plans)[number], enabled: boolean) => { if (enabled) seen.plans.push(plan); return {} } }))
vi.mock('./useProbeStoresOff', () => ({ useProbeStoresOff: () => ({ logs: false, traces: false, loki: true, logNames: { namespace: 'ns_of_app', pod: 'pod', container: 'container' } }) }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

const show = { visibility: 'show', match: 'and', conditions: [{ kind: 'data', hasData: true }] }
function dashboard() {
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: 'kind-a' } },
    spec: {
      time: { from: 'now-1h', to: 'now' }, refresh: '', variables: [], questions: ['why?'],
      panels: { p1: { kind: 'timeseries', title: 'P', show, queries: [{ refId: 'A', expr: 'up' }] } },
      layout: { items: [{ panel: 'p1', x: 0, y: 0, w: 12, h: 6 }] },
    },
  }
}

import { act, createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import { asksData } from './structure'
import DashboardViewPage from './DashboardViewPage'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  Object.assign(seen, { plans: [], ask: null, parts: [] })
  seen.metrics.mockReset()
  seen.logs.mockReset()
})

async function view() {
  const entry = `/dashboards/d-1?filter=${encodeURIComponent('ns_of_app|=|v')}`
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: [entry] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
  for (let i = 0; i < 5; i += 1) await mounted.settle()
  return mounted
}
const probed = () => seen.plans.flatMap((p) => [...p.requests.values()].map((r) => r.expr))

describe('the view page with a filter named as the log store names it', () => {
  it('asks the data condition with the name the panel reads with, never with the other', async () => {
    expect(asksData(show as never)).toBe(true)
    seen.metrics.mockResolvedValue({ available: true, values: [] })
    seen.logs.mockResolvedValue({ values: ['app'] })
    await view()
    expect(probed().length).toBeGreaterThan(0)
    expect(new Set(probed())).toEqual(new Set(['up{namespace="v"}']))
  })

  it('asks no data condition while the names are on their way', async () => {
    seen.metrics.mockImplementation(() => new Promise(() => {}))
    seen.logs.mockResolvedValue({ values: ['app'] })
    await view()
    expect(seen.metrics).toHaveBeenCalled()
    expect(probed()).toEqual([])
  })

  it('hands a question chip the panels with those names', async () => {
    seen.metrics.mockResolvedValue({ available: true, values: [] })
    seen.logs.mockResolvedValue({ values: ['app'] })
    await view()
    await act(async () => { seen.ask!('why?') })
    expect(seen.parts).toHaveLength(1)
    expect(seen.parts[0].ctx.filterLabels?.metricsLack.get('')).toEqual(new Set(['ns_of_app']))
  })
})
