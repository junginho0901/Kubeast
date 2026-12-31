import { afterEach, describe, expect, it, vi } from 'vitest'

// The view page's own lines, seen in what it hands the parts under it: the panel frame's context (the refresh's `live`) and
// Explore's reason, the refresh control's Refresh and pause, and the head line's cluster. The page runs in react-dom with
// a few DOM parts (renderTest.ts) on a dashboard the API stand-in gives; the panels, the pickers and the cluster the page
// reads are replaced by parts that record what they were given.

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
  tags: undefined as string[] | undefined,
  scope: 'kind-a',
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
const servicePanel = vi.hoisted(() => ({ props: null as null | { toMs: number; rangeNow: () => { toMs: number } | null } }))
vi.mock('./serviceDetail/ServiceDetailPanel', () => ({ default: (props: NonNullable<typeof servicePanel.props>) => { servicePanel.props = props; return null } }))

function dashboard() {
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: seen.scope }, tags: seen.tags },
    spec: {
      time: { from: 'now-1h', to: 'now' }, refresh: seen.refresh, variables: [],
      panels: seen.empty ? {} : {
        p1: seen.probe
          ? { kind: 'timeseries', title: 'CPU', show: { conditions: [{ kind: 'data', hasData: true }] }, queries: [{ refId: 'A', store: 'loki', expr: 'sum(count_over_time({app="x"}[1m]))' }] }
          : { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up' }] },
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
  seen.tags = undefined
  seen.scope = 'kind-a'
  vi.restoreAllMocks()
})

async function view(client = new QueryClient()) {
  mounted = await mount(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, { initialEntries: [seen.entry] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
  await mounted.settle()
  return { m: mounted, client }
}
const lastFrame = () => seen.frames[seen.frames.length - 1]
const ctxOf = () => lastFrame().ctx as { live: boolean; cluster: string }

describe('the view page', () => {
  const SERVICE_TAG = 'template:service-overview-otel'
  const button = async (over: Partial<typeof seen>) => {
    Object.assign(seen, { tags: [SERVICE_TAG] }, over)
    const { m } = await view()
    return m.find('dashboard-service-detail')
  }

  it('offers Service details on a dashboard made from the service overview template', async () => {
    expect(await button({})).not.toBeNull()
  })

  it.each([
    ['another tag', { tags: ['template:nodes'] }],
    ['no tag', { tags: undefined }],
    ['a kiosk', { entry: '/dashboards/d-1?kiosk=1' }],
    ['no cluster chosen for a dashboard of any cluster', { scope: '*', cluster: '' }],
  ])('offers no Service details with %s', async (_name, over) => {
    expect(await button(over)).toBeNull()
  })

  it('gives Service details the range of the moment Refresh is pressed, with no auto refresh', async () => {
    Object.assign(seen, { tags: [SERVICE_TAG] })
    const { m } = await view()
    await m.click(m.find('dashboard-service-detail'))
    await m.settle()
    await m.settle()
    const opened = servicePanel.props!
    const later = Date.now() + 600_000
    const now = vi.spyOn(Date, 'now').mockReturnValue(later)
    expect(opened.rangeNow()!.toMs).toBeGreaterThanOrEqual(opened.toMs + 600_000)
    now.mockRestore()
  })

  it('takes Service details away while the dashboard is edited', async () => {
    Object.assign(seen, { tags: [SERVICE_TAG], me: { email: 'a@b.c', permissions_matrix: { 'kind-a': ['resource.dashboard.read', 'resource.dashboard.write'] } } })
    const { m } = await view()
    expect(m.find('dashboard-service-detail')).not.toBeNull()
    await m.click(m.find('dashboard-edit'))
    await m.settle()
    expect(m.find('dashboard-live-hint')).not.toBeNull()
    expect(m.find('dashboard-service-detail')).toBeNull()
  })

  it('a data condition reads no LogQL metric of a cluster with no log store, and reads it where the store is', async () => {
    seen.probe = true
    seen.logsOff = true
    await view()
    expect(seen.plan?.requests.size).toBe(0)
    await mounted?.unmount()
    seen.logsOff = false
    await view()
    expect(seen.plan?.requests.size).toBe(1)
  })

  it('S6c: a dashboard that refreshes has its panels live, one with no refresh has none', async () => {
    await view()
    expect(seen.frames.length).toBeGreaterThan(0)
    expect(ctxOf().live).toBe(true)
    await mounted?.unmount()
    seen.frames = []
    seen.refresh = ''
    await view()
    expect(ctxOf().live).toBe(false)
  })

  it('S6c: pausing the refresh takes the panels off live', async () => {
    const { m } = await view()
    expect(ctxOf().live).toBe(true)
    const { act } = await import('react')
    await act(async () => { seen.controls!.onPause(true) })
    expect(ctxOf().live).toBe(false)
    await m.settle()
  })

  it('S6c: Refresh asks again the console lists and the node graph too, not only the queries', async () => {
    const { client } = await view()
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue()
    seen.controls!.onNow()
    expect(invalidate).toHaveBeenCalledTimes(1)
    const asks = (invalidate.mock.calls[0][0] as unknown as { predicate: (q: { queryKey: unknown[] }) => boolean }).predicate
    const key = (part: string) => ({ queryKey: ['dashboards', part, 'kind-a'] })
    for (const part of ['query', 'logs', 'variables', 'alertlist', 'dashlist', 'annolist', 'nodegraph', 'issues', 'logMetric', 'traceSearch', 'traceMetric', 'trace']) expect(asks(key(part)), part).toBe(true)
    expect(asks(key('one'))).toBe(false)
  })

  it('S1: a panel of another cluster than the console\'s gets Explore\'s reason, one of the same none', async () => {
    seen.cluster = 'kind-b'
    await view()
    expect(lastFrame().exploreBlocked).toBeTruthy()
    await mounted?.unmount()
    seen.frames = []
    seen.cluster = 'kind-a'
    await view()
    expect(lastFrame().exploreBlocked).toBeUndefined()
  })

  it('S1: the head line is given the dashboard\'s cluster, and its Try again reads that cluster\'s failed reads', async () => {
    // the console is on another cluster than the dashboard, so the console's is not mistaken for the dashboard's
    seen.cluster = 'kind-b'
    const { m, client } = await view()
    const refetch = vi.spyOn(client, 'refetchQueries').mockResolvedValue()
    const tell = lastFrame().tell as (name: string, shown: unknown) => void
    const { act } = await import('react')
    await act(async () => {
      tell('a', { title: 'a', kind: 'timeseries', state: 'failed', reason: 'upstream down' })
      tell('b', { title: 'b', kind: 'timeseries', state: 'failed', reason: 'upstream down' })
    })
    await m.click(m.find('dashboard-read-retry'))
    const filters = refetch.mock.calls[0][0] as { predicate: (q: unknown) => boolean }
    const failed = (cluster: string) => ({ state: { status: 'error' }, queryKey: ['dashboards', 'query', cluster] })
    expect(filters.predicate(failed('kind-a'))).toBe(true)
    expect(filters.predicate(failed('kind-b'))).toBe(false)
  })

  it('S4: a link to one log line opens the logs panel with that line to focus, and no other panel is given one', async () => {
    seen.logs = true
    seen.entry = '/dashboards/d-1?viewPanel=p2&logline=1700000000000000000'
    await view()
    const actionsOf = (name: string) => seen.frames.filter((f) => f.name === name).map((f) => f.actions as Record<string, unknown>)
    const logs = actionsOf('p2')
    expect(logs.length).toBeGreaterThan(0)
    expect(logs.some((a) => a.focusLine === '1700000000000000000')).toBe(true)
    expect(actionsOf('p1').every((a) => a.focusLine === undefined)).toBe(true)
  })

  it('S4: without ?logline= or for another viewed panel the logs panel is given no line to focus', async () => {
    seen.logs = true
    seen.entry = '/dashboards/d-1?viewPanel=p2'
    await view()
    expect(seen.frames.filter((f) => f.name === 'p2').every((a) => (a.actions as Record<string, unknown>).focusLine === undefined)).toBe(true)
    await mounted?.unmount()
    seen.frames = []
    seen.entry = '/dashboards/d-1?viewPanel=p1&logline=5'
    await view()
    expect(seen.frames.filter((f) => f.name === 'p2').every((a) => (a.actions as Record<string, unknown>).focusLine === undefined)).toBe(true)
  })

  it('S11: the alarms-only button turns the view on and off through the address', async () => {
    const { m } = await view()
    const pressed = () => m.props(m.find('dashboard-alarms-only'))['aria-pressed']
    expect(pressed()).toBe(false)
    await m.click(m.find('dashboard-alarms-only'))
    expect(pressed()).toBe(true)
    await m.click(m.find('dashboard-alarms-only'))
    expect(pressed()).toBe(false)
  })

  it('S11: the A key turns alarms only on, R reads again, ? opens the help, and Ctrl+A is no shortcut', async () => {
    const { m, client } = await view()
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue()
    const { act } = await import('react')
    const press = async (key: string, extra: Record<string, unknown> = {}) => act(async () => {
      window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...extra }))
    })
    const pressed = () => m.props(m.find('dashboard-alarms-only'))['aria-pressed']
    await press('a')
    expect(pressed()).toBe(true)
    await press('a')
    expect(pressed()).toBe(false)
    await press('a', { ctrlKey: true })
    expect(pressed()).toBe(false)
    await press('r')
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(m.text()).not.toContain('dashboards.shortcuts.refresh')
    await press('?', { shiftKey: true })
    expect(m.text()).toContain('dashboards.shortcuts.refresh')
  })

  describe('an empty dashboard: the editor\'s AI box', () => {
    const grants = (...own: string[]) => ({ email: 'a@b.c', permissions_matrix: { 'kind-a': own } })
    const ALL = ['resource.dashboard.write', 'ai.tool.dashboards_create']

    it('has no starter questions; a link to the editor shows where the AI, the module, the permissions and a write are there', async () => {
      Object.assign(seen, { empty: true, ai: 'on', modules: ['dashboards'], me: grants(...ALL) })
      const { m } = await view()
      expect(m.find('ai-starters')).toBeNull()
      expect(m.find('view-ai-draft-link')).not.toBeNull()
    })

    it.each([
      ['AI off', { ai: 'off' }],
      ['the module off', { modules: [] as string[] }],
      ['no tool permission', { me: grants('resource.dashboard.write') }],
      ['no write', { me: grants('ai.tool.dashboards_create') }],
    ])('has no link with %s', async (_name, over) => {
      Object.assign(seen, { empty: true, ai: 'on', modules: ['dashboards'], me: grants(...ALL) }, over)
      const { m } = await view()
      expect(m.find('view-ai-draft-link')).toBeNull()
    })

    it('has no link on a dashboard with panels', async () => {
      Object.assign(seen, { ai: 'on', modules: ['dashboards'], me: grants(...ALL) })
      const { m } = await view()
      expect(m.find('view-ai-draft-link')).toBeNull()
    })
  })

  it('F-pause: the refresh tick runs while the refresh is on and stops while it is paused', async () => {
    const every = vi.spyOn(window, 'setInterval')
    const { m } = await view()
    const ticks = () => every.mock.calls.filter((c) => c[1] === 30_000).length
    expect(ticks()).toBe(1)
    const { act } = await import('react')
    await act(async () => { seen.controls!.onPause(true) })
    await act(async () => { seen.controls!.onPause(false) })
    expect(ticks()).toBe(2)
    await act(async () => { seen.controls!.onPause(true) })
    expect(ticks()).toBe(2)
    await m.settle()
  })
})
