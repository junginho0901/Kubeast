import { afterEach, describe, expect, it, vi } from 'vitest'

// What the view page passes to the parts the variable and refresh work built: the ad hoc suggestions (`suggest` on the
// variable bars), the refresh dot's read outcome (`failures`, `updatedAtMs`) and the panel's mark for a variable whose All
// stands for a cut list (`cutAll`). The page runs in react-dom with the parts under it replaced, as timeViewControls.test.ts does.

const seen = vi.hoisted(() => ({
  frames: [] as Array<Record<string, unknown>>,
  bars: [] as Array<Record<string, unknown>>,
  refresh: [] as Array<Record<string, unknown>>,
  labelCalls: [] as Array<Record<string, unknown>>,
  spec: {} as Record<string, unknown>,
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./panels/useNavSources', () => ({ useNavSources: () => ({ offered: [], metrics: false }) }))
vi.mock('./PanelFrame', () => ({ default: (props: Record<string, unknown>) => { seen.frames.push(props); return null } }))
vi.mock('./RefreshControls', () => ({ default: (props: Record<string, unknown>) => { seen.refresh.push(props); return null } }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: (props: Record<string, unknown>) => { seen.bars.push(props); return null } }))
vi.mock('./ViewMenu', () => ({ default: () => null }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { children?: unknown }) => props.children ?? null }))
vi.mock('./ExportDialog', () => ({ default: () => null }))
vi.mock('./AlertLaneStrip', () => ({ default: () => null }))
vi.mock('./ai/StarterQuestions', () => ({ default: () => null }))
vi.mock('./api', () => ({
  dashboardsApi: { get: async () => ({ dashboard: dashboard(), visibility: 'shared', owner_user_id: 'u', created_at: '', updated_at: '' }) },
  queryApi: { labels: async (_cluster: string, args: Record<string, unknown>) => { seen.labelCalls.push(args); return { values: ['a', 'b'], names: ['pod'], truncated: true } } },
}))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ email: 'a@b.c', permissions_matrix: { 'kind-a': ['resource.dashboard.read', 'resource.dashboard.write'] } }) } }))
vi.mock('./edit/PanelEditor', () => ({ default: () => null }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }) }))
vi.mock('./useGrafanaAnnotations', () => import('./noGrafanaAnnotations'))
vi.mock('./useProbeStoresOff', () => ({ useProbeStoresOff: () => ({ logs: false, traces: false }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => 'off' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

function dashboard() {
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: 'kind-a' } },
    spec: {
      time: { from: 'now-1h', to: 'now' }, refresh: '', variables: [],
      panels: {
        p1: { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up{pod=~"$pod"}' }] },
        p2: { kind: 'timeseries', title: 'Disk', queries: [{ refId: 'A', expr: 'up' }] },
      },
      layout: { items: [{ panel: 'p1', x: 0, y: 0, w: 12, h: 6 }, { panel: 'p2', x: 0, y: 6, w: 12, h: 6 }] },
      ...seen.spec,
    },
  }
}

import { createElement } from 'react'
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import DashboardViewPage from './DashboardViewPage'
import { ALL } from './variables'
import { failuresAfter } from './refreshState'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.frames = []
  seen.bars = []
  seen.refresh = []
  seen.labelCalls = []
  seen.spec = {}
})

async function view(client: QueryClient, search = '') {
  mounted = await mount(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, { initialEntries: [`/dashboards/d-1${search}`] },
    createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
  await mounted.settle()
  return mounted
}
const last = <T,>(rows: T[]): T => rows[rows.length - 1]
const act = async (f: () => void) => { const { act: a } = await import('react'); await a(async () => { f() }) }

describe('the variable bars of the view page', () => {
  it('are given a way to suggest label names and values, which reads the labels of the cluster\'s metrics store', async () => {
    seen.spec = { variables: [{ name: 'tag', kind: 'adhoc' }] }
    await view(new QueryClient())
    const suggest = last(seen.bars).suggest as ((r: { fn: string; label?: string }) => Promise<string[]>) | undefined
    expect(typeof suggest).toBe('function')
    expect(await suggest!({ fn: 'label_names' })).toEqual({ values: ['pod'], truncated: true })
    expect(await suggest!({ fn: 'label_values', label: 'pod' })).toEqual({ values: ['a', 'b'], truncated: true })
    expect(seen.labelCalls.some((c) => c.label === 'pod')).toBe(true)
  })
})

describe('the section and tab variable bars of the view page', () => {
  it('are each given the way to suggest, as the bar of the head is', async () => {
    const custom = (name: string) => ({ name, kind: 'custom', options: [{ text: 'x', value: 'x' }] })
    seen.spec = {
      variables: [{ name: 'tag', kind: 'adhoc' }],
      layout: {
        items: [{ panel: 'p1', x: 0, y: 0, w: 12, h: 6 }],
        rows: [
          { title: 'Section', y: 6, variables: [custom('own')], items: [{ panel: 'p2', x: 0, y: 7, w: 12, h: 6 }] },
          { title: 'Tab', tab: true, y: 20, variables: [custom('tabvar')], items: [] },
        ],
      },
    }
    await view(new QueryClient())
    const barOf = (name: string) => seen.bars.filter((b) => (b.variables as Array<{ name: string }>).some((v) => v.name === name))
    for (const name of ['tag', 'own', 'tabvar']) {
      const bars = barOf(name)
      expect(bars.length, name).toBeGreaterThan(0)
      expect(typeof last(bars).suggest, name).toBe('function')
    }
  })
})

describe('the panels of the view page', () => {
  it('name a cut All by the panel, not by its title: panels of one title differ, a panel with no title is named', async () => {
    seen.spec = {
      variables: [{ name: 'pod', kind: 'query', query: { fn: 'label_values', expr: '', label: 'pod' }, includeAll: true, multi: true }],
      panels: {
        p1: { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up{pod=~"$pod"}' }] },
        p2: { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up' }] },
        p3: { kind: 'timeseries', queries: [{ refId: 'A', expr: 'up{pod=~"$pod"}' }] },
      },
      layout: { items: [{ panel: 'p1', x: 0, y: 0, w: 8, h: 6 }, { panel: 'p2', x: 8, y: 0, w: 8, h: 6 }, { panel: 'p3', x: 16, y: 0, w: 8, h: 6 }] },
    }
    await view(new QueryClient(), `?var-pod=${encodeURIComponent(ALL)}`)
    const cutAllOf = (key: string) => last(seen.frames.filter((f) => f.name === key)).cutAll
    expect(cutAllOf('p1')).toEqual(['pod'])
    expect(cutAllOf('p2')).toEqual([])
    expect(cutAllOf('p3')).toEqual(['pod'])
  })

  it('name the variables whose All stands for a cut list that they are built on, and only those', async () => {
    seen.spec = { variables: [{ name: 'pod', kind: 'query', query: { fn: 'label_values', expr: '', label: 'pod' }, includeAll: true, multi: true }] }
    await view(new QueryClient(), `?var-pod=${encodeURIComponent(ALL)}`)
    const cutAllOf = (title: string) => seen.frames.filter((f) => f.title === title).map((f) => f.cutAll)
    expect(last(cutAllOf('CPU'))).toEqual(['pod'])
    expect(last(cutAllOf('Disk'))).toEqual([])
  })

  it('name a cut All of a row\'s own variable on the panels of that row, and not on the others', async () => {
    seen.spec = {
      panels: {
        p1: { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up{pod=~"$rowpod"}' }] },
        p2: { kind: 'timeseries', title: 'Disk', queries: [{ refId: 'A', expr: 'up{pod=~"$rowpod"}' }] },
      },
      layout: {
        items: [{ panel: 'p1', x: 0, y: 0, w: 12, h: 6 }],
        rows: [{ title: 'Section', y: 6, variables: [{ name: 'rowpod', kind: 'query', query: { fn: 'label_values', expr: '', label: 'pod' }, includeAll: true, multi: true }], items: [{ panel: 'p2', x: 0, y: 7, w: 12, h: 6 }] }],
      },
    }
    await view(new QueryClient(), `?var-rowpod=${encodeURIComponent(ALL)}`)
    const cutAllOf = (key: string) => last(seen.frames.filter((f) => f.name === key)).cutAll
    expect(cutAllOf('p2')).toEqual(['rowpod'])
    expect(cutAllOf('p1')).toEqual([])
  })

  const rowPod = { name: 'rowpod', kind: 'query', query: { fn: 'label_values', expr: '', label: 'pod' }, includeAll: true, multi: true }
  const largeOf = (key: string) => last(seen.frames.filter((f) => f.name === key && (f.actions as { enlarge?: unknown }).enlarge === undefined))
  const scopeNames = (frame: Record<string, unknown>) => ((frame.ctx as { scope: { variables: Array<{ name: string }> } }).scope.variables).map((v) => v.name)

  it('View large of a panel in a row reads its own variable as the row does: the cut All and the query scope', async () => {
    seen.spec = {
      panels: { p1: { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up{pod=~"$rowpod"}' }] } },
      layout: { items: [], rows: [{ title: 'Section', y: 0, variables: [rowPod], items: [{ panel: 'p1', x: 0, y: 1, w: 12, h: 6 }] }] },
    }
    await view(new QueryClient(), `?var-rowpod=${encodeURIComponent(ALL)}&viewPanel=p1`)
    expect(largeOf('p1').cutAll).toEqual(['rowpod'])
    expect(scopeNames(largeOf('p1'))).toContain('rowpod')
  })

  it('View large of a panel in a tab reads the tab\'s own variable too', async () => {
    seen.spec = {
      panels: { p1: { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up{pod=~"$rowpod"}' }] } },
      layout: { items: [], rows: [{ title: 'Tab', tab: true, y: 0, variables: [rowPod], items: [{ panel: 'p1', x: 0, y: 1, w: 12, h: 6 }] }] },
    }
    await view(new QueryClient(), `?var-rowpod=${encodeURIComponent(ALL)}&viewPanel=p1`)
    expect(largeOf('p1').cutAll).toEqual(['rowpod'])
    expect(scopeNames(largeOf('p1'))).toContain('rowpod')
  })

  it('View large of a panel in a tab inside a tab bar opened from a link reads that tab\'s variable though another tab is chosen', async () => {
    seen.spec = {
      panels: {
        p0: { kind: 'timeseries', title: 'Disk', queries: [{ refId: 'A', expr: 'up' }] },
        p1: { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up{pod=~"$rowpod"}' }] },
      },
      layout: { items: [], rows: [
        { title: 'T1', tab: true, y: 0, items: [{ panel: 'p0', x: 0, y: 1, w: 12, h: 6 }] },
        { title: 'T2', tab: true, y: 10, variables: [rowPod], items: [{ panel: 'p1', x: 0, y: 11, w: 12, h: 6 }] },
      ] },
    }
    await view(new QueryClient(), `?var-rowpod=${encodeURIComponent(ALL)}&viewPanel=p1`)
    expect(largeOf('p1').cutAll).toEqual(['rowpod'])
    expect(scopeNames(largeOf('p1'))).toContain('rowpod')
  })

  it('View large of a panel in a folded row opened from a link reads that row\'s variable', async () => {
    seen.spec = {
      panels: { p1: { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up{pod=~"$rowpod"}' }] } },
      layout: { items: [], rows: [{ title: 'Section', collapsed: true, y: 0, variables: [rowPod], items: [{ panel: 'p1', x: 0, y: 1, w: 12, h: 6 }] }] },
    }
    await view(new QueryClient(), `?var-rowpod=${encodeURIComponent(ALL)}&viewPanel=p1`)
    expect(largeOf('p1').cutAll).toEqual(['rowpod'])
    expect(scopeNames(largeOf('p1'))).toContain('rowpod')
  })

  it('View large of a panel in a row inside a tab reads the tab\'s variable and the row\'s own', async () => {
    const tabPod = { ...rowPod, name: 'tabpod' }
    seen.spec = {
      panels: { p1: { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up{pod=~"$rowpod",job=~"$tabpod"}' }] } },
      layout: { items: [], rows: [
        { title: 'Tab', tab: true, y: 0, variables: [tabPod], items: [] },
        { title: 'Section', y: 5, variables: [rowPod], items: [{ panel: 'p1', x: 0, y: 6, w: 12, h: 6 }] },
      ] },
    }
    await view(new QueryClient(), `?var-rowpod=${encodeURIComponent(ALL)}&var-tabpod=${encodeURIComponent(ALL)}&viewPanel=p1`)
    expect([...largeOf('p1').cutAll as string[]].sort()).toEqual(['rowpod', 'tabpod'])
    expect(scopeNames(largeOf('p1')).sort()).toEqual(expect.arrayContaining(['rowpod', 'tabpod']))
  })
})

describe('the refresh dot of the view page', () => {
  it('is not drawn before a first read has settled: a view with no panel read never gives it a state', async () => {
    await view(new QueryClient())
    expect(seen.refresh.length).toBeGreaterThan(0)
    for (const props of seen.refresh) {
      expect(props.failures).toBeUndefined()
      expect(props.updatedAtMs).toBeUndefined()
    }
  })

  it('counts a failed refresh once, however many reads settle after it, and again for the next refresh', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const observer = new QueryObserver(client, { queryKey: ['dashboards', 'query', 'once'], queryFn: async () => { await new Promise((r) => setTimeout(r, 30)); throw new Error('down') }, retry: false, enabled: false })
    const other = new QueryObserver(client, { queryKey: ['dashboards', 'query', 'other'], queryFn: async () => { await new Promise((r) => setTimeout(r, 30)); return 1 }, retry: false, enabled: false })
    const stops = [observer.subscribe(() => undefined), other.subscribe(() => undefined)]
    try {
      const m = await view(client)
      const props = () => last(seen.refresh)
      await observer.refetch()
      await m.settle()
      expect(props().failures).toBe(1)
      // another read settles while the failed one stays on screen: the same refresh, not a second failure
      await other.refetch()
      await m.settle()
      expect(props().failures).toBe(1)
      // a press of Refresh is the next refresh
      await new Promise((r) => setTimeout(r, 5))
      await act(() => (props().onNow as () => void)())
      await m.settle()
      await observer.refetch()
      await m.settle()
      expect(props().failures).toBe(2)
    } finally { stops.forEach((s) => s()) }
  })

  it('counts a refresh whose read failed and a refresh that read well, and keeps the time of the last good one', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    let fail = true
    const observer = new QueryObserver(client, { queryKey: ['dashboards', 'query', 'wiring'], queryFn: async () => { await new Promise((r) => setTimeout(r, 30)); if (fail) throw new Error('down'); return 1 }, retry: false, enabled: false })
    const stop = observer.subscribe(() => undefined)
    try {
      const m = await view(client)
      const props = () => last(seen.refresh)
      await observer.refetch()
      await m.settle()
      expect(props().failures).toBe(1)
      expect(props().updatedAtMs).toBeUndefined()
      // the next refresh (a press of Refresh)
      await new Promise((r) => setTimeout(r, 5))
      await act(() => (props().onNow as () => void)())
      await m.settle()
      await observer.refetch()
      await m.settle()
      expect(props().failures).toBe(2)
      fail = false
      await observer.refetch()
      await m.settle()
      expect(props().failures).toBe(0)
      expect(typeof props().updatedAtMs).toBe('number')
    } finally { stop() }
  })

  it('counts failures in a row: one more for a failed refresh, none after a good one', () => {
    expect(failuresAfter(0, true)).toBe(1)
    expect(failuresAfter(1, true)).toBe(2)
    expect(failuresAfter(2, false)).toBe(0)
  })
})
