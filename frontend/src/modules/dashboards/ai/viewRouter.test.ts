import { afterEach, describe, expect, it, vi } from 'vitest'

// The AI help on the dashboard's view, on the real view page: DashboardViewPage mounted on a MemoryRouter and react-router's own
// useSearchParams (the fake DOM of renderTest.ts), with the panel reads, the variables bar and the grants replaced as
// valueFilterView.test.ts has them. One answer that adds a filter and picks a variable (and, in another case, two variables)
// must reach the address as one write, and one undo must take it back as one write.

const seen = vi.hoisted(() => ({
  searches: [] as string[],
  bar: null as null | { variables: Array<{ name: string; value: string[] }>; viewerFilters?: Array<{ key: string; operator: string; value: string }> },
  post: null as null | ((...a: unknown[]) => unknown),
}))
const post = vi.hoisted(() => vi.fn())
const on = vi.hoisted(() => ({ modules: [] as string[], grants: [] as string[] }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./../strings', () => ({}))
vi.mock('./../screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./../usePanelResult', () => ({ usePanelResult: () => ({ result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, loading: false, refreshing: false, unavailable: false }) }))
vi.mock('./../WhyEmpty', () => ({ default: () => null }))
vi.mock('./../useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./../useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('./../exemplars', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useExemplars: () => null }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('./../VariablesBar', () => ({ default: (props: NonNullable<typeof seen.bar>) => { seen.bar = props; return null } }))
vi.mock('./../RefreshControls', () => ({ default: () => null }))
vi.mock('./../TimeRangePicker', () => ({ default: () => null }))
vi.mock('./../ViewMenu', () => ({ default: () => null }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { children?: unknown }) => props.children ?? null }))
vi.mock('./../ExportDialog', () => ({ default: () => null }))
vi.mock('./../AlertLaneStrip', () => ({ default: () => null }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: on.modules, known: true }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => true, permissions: {} }) }))
vi.mock('./../api', () => ({
  dashboardsApi: { get: async () => ({ dashboard: dashboard(), visibility: 'shared', owner_user_id: 'u', created_at: '', updated_at: '' }) },
  queryApi: new Proxy({}, { get: () => () => new Promise(() => {}) }),
  QUERY_BASE: '/obs',
}))
vi.mock('@/services/api', () => ({
  api: { me: async () => ({ email: 'a@b.c', permissions_matrix: { 'kind-a': ['ai.tool.dashboards_assist', 'resource.dashboard.read', 'resource.dashboard.write', ...on.grants] } }) },
}))
vi.mock('@/services/api/client', () => ({ FORBIDDEN_EVENT: 'api:forbidden', LIST_STATUS_EVENT: 'api:list-status', READ_ANSWERED_EVENT: 'api:read-answered', client: { post } }))
vi.mock('@/utils/uiLang', () => ({ uiLang: () => 'en' }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => 'on' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

function dashboard() {
  const custom = (name: string, values: string[], current: string) => ({ name, kind: 'custom', options: values.map((v) => ({ text: v, value: v })), current: { text: current, value: current } })
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: 'kind-a' } },
    spec: {
      time: { from: 'now-1h', to: 'now' }, refresh: '', variables: [custom('namespace', ['web', 'api'], 'web'), custom('env', ['prod', 'dev'], 'prod')],
      panels: { h: { kind: 'stat', title: 'H', queries: [{ refId: 'A', expr: 'up' }] } },
      layout: { items: [{ panel: 'h', x: 0, y: 0, w: 6, h: 6 }] },
    },
  }
}

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

import { mount, type Mounted } from '../renderTest'
import DashboardViewPage from '../DashboardViewPage'
import { writeView } from './viewParams'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.searches = []
  seen.bar = null
  on.modules = []
  on.grants = []
  post.mockReset()
  vi.restoreAllMocks()
})

// the address after each render of the page's route: what the router holds, as the writes made it
const Probe = () => { const { search } = useLocation(); if (seen.searches[seen.searches.length - 1] !== search) seen.searches.push(search); return null }

async function view(address = '/dashboards/d-1') {
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: [address] }, createElement(Probe), createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
  // the page and the lazily loaded bar draw after their reads
  for (let i = 0; i < 40 && !mounted.find('view-actions-open'); i++) await mounted.settle()
  return mounted
}

const asked = async (m: Mounted, actions: unknown[]) => {
  post.mockResolvedValueOnce({ data: { say: 'ok', actions, dropped: [] } })
  await m.click(m.find('view-actions-open'))
  await m.change(m.find('view-actions-text'), 'narrow it')
  await m.click(m.find('view-actions-apply'))
  await m.settle()
}
const valueOf = (name: string) => seen.bar?.variables.find((v) => v.name === name)?.value

describe('the AI help on the real view page', () => {
  it('a filter and a variable from one answer reach the address as one write, and one undo takes both out as one write', async () => {
    const m = await view()
    expect(valueOf('env')).toEqual(['prod'])
    const writes = seen.searches.length
    await asked(m, [{ id: 'add_filter', args: { key: 'namespace', op: '=', value: 'api' } }, { id: 'set_variable', args: { name: 'env', value: 'dev' } }])
    expect(post).toHaveBeenCalledTimes(1)
    expect(seen.searches.length).toBe(writes + 1)
    const params = new URLSearchParams(seen.searches[seen.searches.length - 1])
    expect(params.getAll('filter')).toEqual(['namespace|=|api'])
    expect(params.getAll('var-env')).toEqual(['dev'])
    expect(seen.bar?.viewerFilters).toEqual([{ key: 'namespace', operator: '=', value: 'api' }])
    expect(valueOf('env')).toEqual(['dev'])
    await m.click(m.find('view-actions-undo'))
    await m.settle()
    expect(seen.searches.length).toBe(writes + 2)
    expect(seen.bar?.viewerFilters ?? []).toEqual([])
    expect(valueOf('env')).toEqual(['prod'])
  })

  it('two variables from one answer both land, and both go back', async () => {
    const m = await view()
    await asked(m, [{ id: 'set_variable', args: { name: 'env', value: 'dev' } }, { id: 'set_variable', args: { name: 'namespace', value: 'api' } }])
    expect([valueOf('env'), valueOf('namespace')]).toEqual([['dev'], ['api']])
    await m.click(m.find('view-actions-undo'))
    await m.settle()
    expect([valueOf('env'), valueOf('namespace')]).toEqual([['prod'], ['web']])
  })
})

describe('the real view page, further', () => {
  it('an answer that only takes a filter off reaches the address, one undo puts it back, and the zone goes with the press', async () => {
    const m = await view('/dashboards/d-1?filter=namespace%7C%3D%7Capi')
    await asked(m, [{ id: 'remove_filter', args: { n: 1 } }])
    expect(seen.bar?.viewerFilters ?? []).toEqual([])
    expect((post.mock.calls[0][1] as { facts: { time_zone?: string } }).facts.time_zone).toBeTruthy()
    await m.click(m.find('view-actions-undo'))
    await m.settle()
    expect(seen.bar?.viewerFilters).toEqual([{ key: 'namespace', operator: '=', value: 'api' }])
  })

  it.each([['the page', '/dashboards/d-1', true], ['a kiosk', '/dashboards/d-1?kiosk=1', false]])('the button that opens the change with the AI is on %s: %s', async (_name, address, there) => {
    on.modules = ['dashboards']
    on.grants = ['ai.tool.dashboards_create']
    const m = await view(address)
    for (let i = 0; i < 10; i++) await m.settle()
    expect(!!m.find('view-ai-fix-link')).toBe(there)
  })
})

describe('writeView', () => {
  it('with an ad hoc variable the filters go to its own entry, and none is written as the empty marker', () => {
    const p = new URLSearchParams('var-adhoc=a|=|b&var-env=prod')
    writeView(p, { filters: [{ key: 'namespace', operator: '=', value: 'api' }], variables: { env: ['dev'] } }, 'adhoc')
    expect(p.getAll('var-adhoc')).toEqual(['namespace|=|api'])
    expect(p.getAll('var-env')).toEqual(['dev'])
    writeView(p, { filters: [] }, 'adhoc')
    expect(p.getAll('var-adhoc')).toEqual(['|=|'])
  })
})
