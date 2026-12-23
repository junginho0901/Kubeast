import { afterEach, describe, expect, it, vi } from 'vitest'

// The view page with its real panel frame and a time series body: a click on a legend name keeps that series, a second
// click brings all back, Ctrl or Cmd toggles one, the colour mark toggles one, a legend of nine series or more has a
// search box with "N / M", and the floating chat is told how many series are shown (a count, no name or value). The reads
// and the page's parts around the panels are replaced; nothing is read when the legend is used.

const seen = vi.hoisted(() => ({
  entry: '/dashboards/d-1',
  reads: 0,
  layers: [] as { data?: Record<string, unknown> }[],
  total: 3,
  listeners: new Set<() => void>(),
}))

const at = Math.floor(Date.now() / 1000)
// 'name@2' is the series named name whose instance label is 2
const frameNamed = (spec: string) => { const [name, instance = '1'] = spec.split('@'); return { refId: 'A', name, labels: { pod: name, instance }, times: [at - 600, at - 300, at - 60], values: [1, 1, 1] } }
// a new object for each answer, as a refresh gives one
let answer = { frames: [] as ReturnType<typeof frameNamed>[], moreSeries: 0, logs: [], logsTruncated: false, at: 1 }
const setNames = (names: string[]) => { seen.total = names.length; answer = { frames: names.map(frameNamed), moreSeries: 0, logs: [], logsTruncated: false, at: answer.at + 1 } }
const setSeries = (n: number) => setNames(Array.from({ length: n }, (_, i) => `s${i}`))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o && 'n' in o ? `${key} ${o.n}/${o.of}` : key) }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useForcedColors: () => false,
  resolveColor: (c: string) => c,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./usePanelResult', async () => {
  const { useSyncExternalStore } = await import('react')
  const subscribe = (l: () => void) => { seen.listeners.add(l); return () => { seen.listeners.delete(l) } }
  // each answer has its own read time, as a read again has
  return { usePanelResult: () => { const r = useSyncExternalStore(subscribe, () => answer); return { result: r, loading: false, refreshing: false, unavailable: false, readAt: r.at, readKey: String(r.at) } } }
})
vi.mock('./WhyEmpty', () => ({ default: () => null }))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('./exemplars', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useExemplars: () => null }))
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: () => null }))
vi.mock('./ViewMenu', () => ({ default: () => null }))
vi.mock('@/components/ModalFrame', () => ({ ModalFrame: (props: { children?: unknown }) => props.children ?? null }))
vi.mock('./ExportDialog', () => ({ default: () => null }))
vi.mock('./AlertLaneStrip', () => ({ default: () => null }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: [], known: true }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => true, permissions: {} }) }))
vi.mock('./api', () => ({
  dashboardsApi: { get: async () => ({ dashboard: dashboard(), visibility: 'shared', owner_user_id: 'u', created_at: '', updated_at: '' }) },
  queryApi: new Proxy({}, { get: () => () => { seen.reads++; return new Promise(() => {}) } }),
  QUERY_BASE: '/obs',
}))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ email: 'a@b.c' }) } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => 'off' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (layer: { data?: Record<string, unknown> } | null | undefined) => { if (layer) seen.layers.push(layer) } }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

function dashboard() {
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: 'kind-a' } },
    spec: {
      time: { from: 'now-1h', to: 'now' }, refresh: '', variables: [],
      panels: { ts: { kind: 'timeseries', title: 'T', queries: [{ refId: 'A', expr: 'up' }], options: { legend: { showLegend: true, displayMode: 'list', placement: 'bottom' } } } },
      layout: { items: [{ panel: 'ts', x: 0, y: 0, w: 24, h: 8 }] },
    },
  }
}

import { act, createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import DashboardViewPage from './DashboardViewPage'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.reads = 0
  seen.layers.length = 0
  vi.restoreAllMocks()
})

const client = new QueryClient()
const page = () => createElement(QueryClientProvider, { client }, createElement(MemoryRouter, { initialEntries: [seen.entry] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) }))))

async function view() {
  mounted = await mount(page())
  await mounted.settle()
  return mounted
}

// a refresh: the page draws again and the panel gets the answer set last (the panel is not mounted again)
async function refresh(m: Mounted) {
  await act(async () => { for (const l of seen.listeners) l() })
  await m.settle()
}

const names = (m: Mounted) => m.findAll((n) => n.nodeName === 'BUTTON' && n.attributes['aria-pressed'] !== undefined && n.attributes['data-testid'] === 'timeseries-legend-name')
const pressed = (m: Mounted) => names(m).map((n) => n.attributes['aria-pressed'])
const click = async (m: Mounted, node: ReturnType<Mounted['find']>, e: Record<string, unknown> = {}) => {
  await act(async () => { (m.props(node).onClick as (ev: unknown) => void)({ preventDefault() {}, stopPropagation() {}, ...e }) })
}
const told = () => {
  const last = [...seen.layers].reverse().find((l) => Array.isArray(l.data?.panels))
  return (last?.data?.panels as { name: string; series?: number; visible_series?: { shown: number; of: number } }[] | undefined)?.find((p) => p.name === 'ts')
}

describe('the legend of a time series panel in the view page', () => {
  it('keeps one series on a click, brings all back on the second, and reads nothing', async () => {
    setSeries(3)
    const m = await view()
    expect(pressed(m)).toEqual(['true', 'true', 'true'])
    await click(m, names(m)[1])
    expect(pressed(m)).toEqual(['false', 'true', 'false'])
    await click(m, names(m)[1])
    expect(pressed(m)).toEqual(['true', 'true', 'true'])
    expect(seen.reads).toBe(0)
  })

  it('toggles one series with Ctrl or Cmd, and with the colour mark', async () => {
    setSeries(3)
    const m = await view()
    await click(m, names(m)[0], { ctrlKey: true })
    expect(pressed(m)).toEqual(['false', 'true', 'true'])
    await click(m, names(m)[2], { metaKey: true })
    expect(pressed(m)).toEqual(['false', 'true', 'false'])
    const dots = m.findAll((n) => n.attributes?.['data-testid'] === 'timeseries-legend-dot')
    expect(dots).toHaveLength(3)
    await click(m, dots[0])
    expect(pressed(m)).toEqual(['true', 'true', 'false'])
  })

  it('Ctrl+Enter on a name acts as a Ctrl click', async () => {
    setSeries(3)
    const m = await view()
    const prevented = vi.fn()
    await act(async () => { (m.props(names(m)[0]).onKeyDown as (ev: unknown) => void)({ key: 'Enter', ctrlKey: true, preventDefault: prevented }) })
    expect(prevented).toHaveBeenCalled()
    expect(pressed(m)).toEqual(['false', 'true', 'true'])
  })

  it('has no search box under nine series, and one with N / M from nine', async () => {
    setSeries(8)
    let m = await view()
    expect(m.find('timeseries-legend-search')).toBeNull()
    await mounted?.unmount()
    setSeries(10)
    m = await view()
    expect(m.find('timeseries-legend-search')).not.toBeNull()
    expect(m.find('timeseries-legend-count')?.textContent).toContain('10/10')
    // read out in words once, never as a live region that speaks on each key
    expect(m.find('timeseries-legend-count')?.textContent).toContain('legendCountSr')
    expect(m.findAll((n) => n.attributes?.['aria-live'] !== undefined && n.attributes?.['data-testid'] === 'timeseries-legend-count')).toHaveLength(0)
    // the element that scrolls carries the legend's test id, so a check of its overflow can fail
    expect(m.find('timeseries-legend')?.nodeName).toBe('UL')
    // the colour mark has a 24px box of its own, beside the name button (not over its text), with no Tab stop
    const dot = m.find('timeseries-legend-dot')
    expect(String(m.props(dot).className)).toMatch(/\bh-6\b.*\bw-6\b/)
    expect(dot?.nodeName).toBe('SPAN')
    expect(dot?.parentNode?.nodeName).not.toBe('BUTTON')
    expect(m.props(dot).tabIndex).toBeUndefined()
    expect(String(m.props(names(m)[0]).className)).toContain('min-w-6')
    expect(m.findAll((n) => n.attributes?.role === 'status' && n.parentNode?.attributes?.['data-testid'] === 'timeseries-legend-count')).toHaveLength(1)
    await m.change(m.find('timeseries-legend-search'), 's1')
    // s1 only: the search filters the rows and leaves the plot alone
    expect(names(m)).toHaveLength(1)
    expect(m.find('timeseries-legend-count')?.textContent).toContain('1/10')
    await m.change(m.find('timeseries-legend-search'), '')
    await click(m, names(m)[0])
    expect(m.find('timeseries-legend-count')?.textContent).toContain('1/10')
  })

  const labelled = (m: Mounted) => names(m).map((n) => `${n.textContent}:${n.attributes['aria-pressed']}`)

  it('keeps the chosen series when a refreshed answer drops series before it', async () => {
    setNames(['a', 'b', 'c'])
    const m = await view()
    await click(m, names(m)[2])
    expect(labelled(m)).toEqual(['a:false', 'b:false', 'c:true'])
    setNames(['b', 'c'])
    await refresh(m)
    expect(labelled(m)).toEqual(['b:false', 'c:true'])
    expect(told()?.visible_series).toEqual({ shown: 1, of: 2 })
  })

  it('keeps the chosen series when a refreshed answer puts a series before it, and the new one stays hidden', async () => {
    setNames(['a', 'b', 'c'])
    const m = await view()
    await click(m, names(m)[1])
    setNames(['a0', 'a', 'b', 'c'])
    await refresh(m)
    expect(labelled(m)).toEqual(['a0:false', 'a:false', 'b:true', 'c:false'])
    expect(told()?.visible_series).toEqual({ shown: 1, of: 4 })
  })

  it('a chosen series that dropped out leaves every series drawn, the chat told so, and a click keeps the clicked one', async () => {
    setNames(['a', 'b', 'c', 'd'])
    const m = await view()
    await click(m, names(m)[3])
    expect(told()?.visible_series).toEqual({ shown: 1, of: 4 })
    setNames(['a', 'b', 'c'])
    await refresh(m)
    expect(labelled(m)).toEqual(['a:true', 'b:true', 'c:true'])
    expect(told()?.visible_series).toBeUndefined()
    await click(m, names(m)[1])
    expect(labelled(m)).toEqual(['a:false', 'b:true', 'c:false'])
  })

  it('a label that changed (same name, new instance) leaves every series drawn', async () => {
    setNames(['a@1', 'b@1'])
    const m = await view()
    await click(m, names(m)[1])
    expect(labelled(m)).toEqual(['a:false', 'b:true'])
    setNames(['a@2', 'b@2'])
    await refresh(m)
    expect(labelled(m)).toEqual(['a:true', 'b:true'])
    expect(told()?.visible_series).toBeUndefined()
  })

  it('works in the enlarged view of the panel too', async () => {
    setSeries(3)
    seen.entry = '/dashboards/d-1?viewPanel=ts'
    const m = await view()
    seen.entry = '/dashboards/d-1'
    expect(names(m).length).toBeGreaterThanOrEqual(3)
    await click(m, names(m)[1])
    expect(names(m).some((n) => n.attributes['aria-pressed'] === 'false')).toBe(true)
    expect(seen.reads).toBe(0)
  })

  it('tells the floating chat how many series are shown, and no name or value', async () => {
    setSeries(3)
    const m = await view()
    expect(told()?.visible_series).toBeUndefined()
    await click(m, names(m)[1])
    expect(told()?.visible_series).toEqual({ shown: 1, of: 3 })
    expect(JSON.stringify(told())).not.toContain('s1')
    await click(m, names(m)[1])
    expect(told()?.visible_series).toBeUndefined()
  })
})
