import { afterEach, describe, expect, it, vi } from 'vitest'

// Lines of the view page that join the parts other tests hold alone: the refresh the chat is told in a kiosk, the panel
// Explain is given, and a panel that fits its height moving the panels below it. The page runs in react-dom with a few DOM
// parts (renderTest.ts) on a dashboard the API stand-in gives, as viewPageRender.test.ts has it.

const seen = vi.hoisted(() => ({
  frames: [] as Array<Record<string, unknown>>,
  layers: [] as Array<{ data?: Record<string, unknown> } | null>,
  explained: null as null | { panel: { queries: Array<Record<string, unknown>> }; ctx: { fromMs: number; toMs: number }; time: { from: string; to: string } },
  below: {} as Record<string, unknown>,
  variables: [] as Array<Record<string, unknown>>,
  bar: null as null | { variables: Array<{ name: string; dropped?: unknown }>; onChange: (name: string, values: string[]) => void },
  fit: [] as Array<{ id: string; onRows: (id: string, rows: number | undefined) => void }>,
  entry: '/dashboards/d-1',
  refresh: '10s',
  time: { from: 'now-1h', to: 'now' },
  ext: {} as Record<string, unknown>,
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./panels/useNavSources', () => ({ useNavSources: () => ({ offered: [], metrics: false }) }))
vi.mock('./PanelFrame', () => ({ default: (props: Record<string, unknown>) => { seen.frames.push(props); return null } }))
vi.mock('./FitHeight', () => ({ default: (props: { id: string; onRows: (id: string, rows: number | undefined) => void; children?: unknown }) => { seen.fit.push(props); return props.children ?? null } }))
vi.mock('./ai/ViewAssist', () => ({ default: (props: { input: NonNullable<typeof seen.explained> }) => { seen.explained = props.input; return null } }))
vi.mock('./ai/useViewAssist', () => ({ useViewAssistAccess: () => ({ explain: true, fix: false }) }))
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: (props: NonNullable<typeof seen.bar>) => { seen.bar = props; return null } }))
vi.mock('./ViewMenu', () => ({ default: () => null }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { children?: unknown }) => props.children ?? null }))
vi.mock('./ExportDialog', () => ({ default: () => null }))
vi.mock('./AlertLaneStrip', () => ({ default: () => null }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: [], known: true }) }))
vi.mock('./api', () => ({ dashboardsApi: { get: async () => ({ dashboard: dashboard(), visibility: 'shared', owner_user_id: 'u', created_at: '', updated_at: '' }) } }))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ email: 'a@b.c' }), getClusterTimeline: async () => { throw Object.assign(new Error('x'), { response: { status: 403, data: { detail: 'events is forbidden' } } }) } } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }) }))
vi.mock('./useGrafanaAnnotations', () => import('./noGrafanaAnnotations'))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => 'off' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (layer: { data?: Record<string, unknown> } | null) => { seen.layers.push(layer) } }))
vi.mock('./useDataProbes', () => ({ useDataProbes: () => ({}) }))
vi.mock('./useProbeStoresOff', () => ({ useProbeStoresOff: () => ({ logs: false, traces: false, logNames: { namespace: 'namespace', pod: 'pod', container: 'container' } }) }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

function dashboard() {
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: 'kind-a' } },
    spec: {
      ext: seen.ext,
      time: seen.time, refresh: seen.refresh, variables: seen.variables,
      panels: {
        p1: { kind: 'table', title: 'Fit', ext: { [AUTO_HEIGHT_KEY]: true }, queries: [{ refId: 'A', expr: 'up', source: 'other' }, { refId: 'B', expr: 'up', source: 'kept' }] },
        p2: { kind: 'timeseries', title: 'Below', ext: seen.below, queries: [{ refId: 'A', expr: 'up' }] },
      },
      layout: { items: [{ panel: 'p1', x: 0, y: 0, w: 12, h: 6 }, { panel: 'p2', x: 0, y: 6, w: 12, h: 6 }] },
    },
  }
}

import { act, createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type FakeNode, type Mounted } from './renderTest'
import { AUTO_HEIGHT_KEY } from './autoHeight'
import DashboardViewPage from './DashboardViewPage'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  Object.assign(seen, { frames: [], layers: [], explained: null, below: {}, variables: [], bar: null, fit: [], entry: '/dashboards/d-1', refresh: '10s', time: { from: 'now-1h', to: 'now' }, ext: {} })
})

async function view() {
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: [seen.entry] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
  await mounted.settle()
  return mounted
}
const toldRefresh = () => [...seen.layers].reverse().find((l) => l?.data && 'refresh' in l.data)?.data?.refresh
const rowsOf = (m: Mounted) => m.findAll((n: FakeNode) => !!n.style['--dash-row']).map((n) => n.style['--dash-row'])

describe('the view page wiring', () => {
  it('says the annotations could not be read when the timeline read failed', async () => {
    seen.ext = { 'kubeast.annotations': { events: 'warning' } }
    const m = await view()
    expect(m.find('annotations-unread')).not.toBeNull()
  })

  it('tells the chat the refresh a kiosk runs, not the faster one the dashboard asks for', async () => {
    seen.entry = '/dashboards/d-1?kiosk=1'
    const m = await view()
    expect(toldRefresh()).toEqual({ every: '30s', paused: false })
    expect(m.find('kiosk-refresh-floor')).not.toBeNull()
  })

  it('tells the chat of no refresh for a range with both ends fixed, in a kiosk or not', async () => {
    seen.time = { from: '2026-12-01T00:00:00Z', to: '2026-12-01T01:00:00Z' }
    seen.entry = '/dashboards/d-1?kiosk=1'
    const m = await view()
    expect(toldRefresh()).toEqual({ every: 'off' })
    expect(m.find('kiosk-refresh-floor')).toBeNull()
    await mounted?.unmount()
    seen.layers = []
    seen.entry = '/dashboards/d-1'
    await view()
    expect(toldRefresh()).toEqual({ every: 'off' })
  })

  it('gives Explain the panel without the sources the view filled in by default', async () => {
    await view()
    const frame = [...seen.frames].reverse().find((f) => !!(f.actions as { explain?: unknown } | undefined)?.explain && f.title === 'Fit')
    expect(frame).toBeDefined()
    await act(async () => { (frame!.actions as { explain: (ids: string[]) => void }).explain(['A']) })
    await mounted!.settle()
    expect(seen.explained?.panel.queries.map((q) => q.source)).toEqual([undefined, 'kept'])
  })

  it('explains a panel with the label names its frame was told', async () => {
    await view()
    const frame = [...seen.frames].reverse().find((f) => !!(f.actions as { explain?: unknown } | undefined)?.explain && f.title === 'Fit')
    const told = { metricsLack: new Map(), stream: new Map() }
    await act(async () => { (frame!.actions as { explain: (ids: undefined, read: unknown) => void }).explain(undefined, { filterLabels: told, logStore: 'victorialogs', traceStore: 'jaeger' }) })
    await mounted!.settle()
    expect((seen.explained?.ctx as { filterLabels?: unknown } | undefined)?.filterLabels).toBe(told)
    expect(seen.explained?.ctx).toMatchObject({ logStore: 'victorialogs', traceStore: 'jaeger' })
  })

  it('explains a panel left out of the filters without them', async () => {
    seen.below = { 'adhoc.exclude': true }
    seen.entry = `/dashboards/d-1?filter=${encodeURIComponent('team|=|a')}`
    await view()
    const explain = async (title: string) => {
      const frame = [...seen.frames].reverse().find((f) => !!(f.actions as { explain?: unknown } | undefined)?.explain && f.title === title)
      await act(async () => { (frame!.actions as { explain: () => void }).explain() })
      await mounted!.settle()
      return (seen.explained?.ctx as { adhoc?: unknown[] } | undefined)?.adhoc
    }
    expect(await explain('Below')).toEqual([])
    expect(await explain('Fit')).toHaveLength(1)
  })

  it('explains a panel with a time of its own over that time', async () => {
    seen.time = { from: '2026-12-02T00:00:00Z', to: '2026-12-02T01:00:00Z' }
    seen.below = { timeShift: '1d' }
    await view()
    const frame = [...seen.frames].reverse().find((f) => !!(f.actions as { explain?: unknown } | undefined)?.explain && f.title === 'Below')
    await act(async () => { (frame!.actions as { explain: (ids: string[]) => void }).explain([]) })
    await mounted!.settle()
    expect([seen.explained?.ctx.fromMs, seen.explained?.ctx.toMs]).toEqual([Date.parse('2026-12-01T00:00:00Z'), Date.parse('2026-12-01T01:00:00Z')])
    expect(seen.explained?.time).toEqual({ from: '2026-12-01T00:00:00.000Z', to: '2026-12-01T01:00:00.000Z' })
  })

  it('says a value of the link that is not listed, and not one a change of the variable above left behind', async () => {
    seen.variables = [
      { name: 'env', kind: 'custom', options: [{ text: 'a', value: 'a' }, { text: 'b', value: 'b' }] },
      { name: 'pod', kind: 'custom', options: [{ text: 'web-0', value: 'web-0' }], query: { expr: '$env' } },
    ]
    seen.entry = '/dashboards/d-1?var-pod=web-1'
    await view()
    const pod = () => seen.bar!.variables.find((v) => v.name === 'pod')
    expect(pod()?.dropped).toEqual({ from: 'address', values: ['web-1'] })
    await act(async () => { seen.bar!.onChange('env', ['b']) })
    await mounted!.settle()
    expect(seen.bar!.variables.find((v) => v.name === 'env')).toMatchObject({ value: ['b'] })
    expect(pod()?.dropped).toBeUndefined()
  })

  it('moves the panels below when a panel that fits its height reports its rows', async () => {
    const m = await view()
    const box = seen.fit[seen.fit.length - 1]
    expect(box).toBeDefined()
    const before = rowsOf(m)
    await act(async () => { box.onRows(box.id, 20) })
    expect(rowsOf(m)).not.toEqual(before)
  })
})
