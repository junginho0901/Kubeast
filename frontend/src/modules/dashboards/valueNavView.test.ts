import { afterEach, describe, expect, it, vi } from 'vitest'

// The view page with its real panel frames and bodies: the menu of a value drawn on a heatmap cell and on a state block
// lists where the value leads (Explore, the trace its label names, Metrics) and, last, the question to the AI. Opening
// the menu reads nothing and asks the model nothing; the question only fills the floating chat's input. Each of the four
// rules of a console address (the module, the Explore grant, a grant limited to namespaces, a cluster other than the
// console's) turned off alone leaves no such entry.

const TRACE = 'ab'.repeat(16)

const seen = vi.hoisted(() => ({
  entry: '/dashboards/d-1',
  reads: 0,
  drafts: [] as string[],
  items: null as null | { nav?: Array<{ id: string; href?: string; run?: () => void }>; ask?: () => void; links: unknown[]; chips: unknown[] },
  modules: ['dashboards'] as string[],
  has: true,
  grant: null as string[] | null,
  current: 'kind-a',
  traces: undefined as string | undefined,
}))

const at = Math.floor(Date.now() / 1000)
const frameOf = (name: string, v: number) => ({ refId: 'A', name, labels: { pod: 'pod-aaa', namespace: 'ns-a', trace_id: 'ab'.repeat(16) }, times: [at - 600, at - 300, at - 60], values: [v, v, v] })
const answer = { frames: [frameOf('a', 1)], moreSeries: 0, logs: [], logsTruncated: false }

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key}|${JSON.stringify({ ...o, interpolation: undefined })}` : key) }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./usePanelResult', () => ({ usePanelResult: () => ({ result: answer, loading: false, refreshing: false, unavailable: false }) }))
vi.mock('./WhyEmpty', () => ({ default: () => null }))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  const features = () => ({ prometheus: { enabled: true }, logSearch: { enabled: true, clusters: ['kind-a'], backend: 'loki' }, traceStore: { enabled: true, clusters: ['kind-a'], namespaceAttribute: 'team.space', ...(seen.traces ? { backend: seen.traces } : {}) } })
  return { useObsSources: () => obsSourcesOf({ cluster: 'kind-a', features: features() as never, prometheus: { available: true } as never, permissionsReady: true, can: () => true }) }
})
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
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: seen.modules, known: true }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => seen.has, namespacesOn: () => seen.grant, permissions: {} }) }))
vi.mock('./api', () => ({
  dashboardsApi: { get: async () => ({ dashboard: dashboard(), visibility: 'shared', owner_user_id: 'u', created_at: '', updated_at: '' }) },
  queryApi: new Proxy({}, { get: () => () => { seen.reads++; return new Promise(() => {}) } }),
  QUERY_BASE: '/obs',
}))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ email: 'a@b.c' }) } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: seen.current }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => 'off' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: (text: string) => { seen.drafts.push(text) } }))

function dashboard() {
  const q = (store: string) => [{ refId: 'A', expr: 'up_x', store }]
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: 'kind-a' } },
    spec: {
      time: { from: 'now-1h', to: 'now' }, refresh: '', variables: [],
      panels: {
        h: { kind: 'heatmap', title: 'H', queries: q('prometheus') },
        s: { kind: 'state-timeline', title: 'S', queries: q('loki') },
      },
      layout: { items: [{ panel: 'h', x: 0, y: 0, w: 12, h: 6 }, { panel: 's', x: 12, y: 0, w: 12, h: 6 }] },
    },
  }
}

import { createElement, act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import DashboardViewPage from './DashboardViewPage'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.reads = 0
  seen.drafts = []
  seen.items = null
  seen.modules = ['dashboards']
  seen.has = true
  seen.grant = null
  seen.current = 'kind-a'
  seen.traces = undefined
  vi.restoreAllMocks()
})

async function view() {
  // the status the console's own menu holds: the page takes Prometheus from the cache and never reads it
  const client = new QueryClient()
  client.setQueryData(['obs-prometheus-status', 'kind-a'], { available: true })
  mounted = await mount(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, { initialEntries: [seen.entry] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
  await mounted.settle()
  return mounted
}

const pointer = async (m: Mounted, area: ReturnType<Mounted['find']>, type: 'onPointerDown' | 'onPointerUp') => {
  const e = { currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }), setPointerCapture() {} }, pointerId: 1, clientX: 1, clientY: 1, button: 0 }
  await act(async () => { (m.props(area)[type] as (ev: unknown) => void)(e) })
}
const clickCell = async (m: Mounted) => {
  const area = m.find('heatmap-area')
  await pointer(m, area, 'onPointerDown')
  await pointer(m, area, 'onPointerUp')
}
const ids = () => (seen.items?.nav ?? []).map((n) => n.id)

describe('where a value leads, from the menu a click on a value opens on the view page', () => {
  it('a heatmap cell of a metrics panel lists its logs, traces, the trace it names and the series taken apart, then asks the AI, reading nothing', async () => {
    const m = await view()
    await clickCell(m)
    expect(ids()).toEqual(['logs', 'traces', 'trace', 'breakdown'])
    const logs = new URL(seen.items?.nav?.[0].href ?? '', 'https://console.invalid')
    expect(logs.pathname).toBe('/explore')
    expect(logs.searchParams.get('store')).toBe('loki')
    expect(logs.searchParams.get('expr')).toBe('{pod="pod-aaa",namespace="ns-a"}')
    expect(logs.searchParams.get('cluster')).toBe('kind-a')
    // the cell's own bucket, not the dashboard's range
    expect(Number(logs.searchParams.get('to')) - Number(logs.searchParams.get('from'))).toBeLessThan(3_600_000)
    const split = new URL(seen.items?.nav?.[3].href ?? '', 'https://console.invalid')
    expect(split.pathname).toBe('/metrics')
    expect(split.searchParams.get('expr')).toBe('up_x{namespace="ns-a",pod="pod-aaa"}')
    expect(typeof seen.items?.ask).toBe('function')
    expect(seen.reads).toBe(0)
    expect(seen.drafts).toEqual([])
  })

  it('the traces entry names the namespace by the attribute the cluster says its traces hold', async () => {
    const m = await view()
    await clickCell(m)
    const traces = new URL(seen.items?.nav?.[1].href ?? '', 'https://console.invalid')
    expect(traces.searchParams.get('expr')).toBe('{ resource.k8s.pod.name = "pod-aaa" && resource.team.space = "ns-a" }')
  })

  it('a Jaeger cluster gives no address for a pod with no service, and says why on the entry', async () => {
    seen.traces = 'jaeger'
    const m = await view()
    await clickCell(m)
    expect(seen.items?.nav?.[1]).toEqual({ id: 'traces', field: 'pod', why: 'jaeger' })
  })

  it('the question puts a draft in the chat input with the title, the labels and the time, and no value', async () => {
    const m = await view()
    await clickCell(m)
    await act(async () => { seen.items?.ask?.() })
    expect(seen.drafts.length).toBe(1)
    const draft = seen.drafts[0]
    expect(draft).toContain('dashboards.valueMenu.askDraftAt|')
    const o = JSON.parse(draft.split('|')[1]) as Record<string, string>
    expect(o.title).toBe('H')
    expect(o.labels).toBe(`namespace=ns-a, pod=pod-aaa, trace_id=${TRACE}`)
    expect(o.time).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/)
    expect(Object.keys(o).sort()).toEqual(['labels', 'time', 'title'])
    expect(seen.reads).toBe(0)
  })

  it('a state block of a logs panel offers its CPU and traces and not its logs', async () => {
    const m = await view()
    await m.click(m.find('state-span'))
    expect(ids()).toEqual(['traces', 'cpu', 'trace'])
  })

  it('a state block opens Explore on its own span, not on a step before it', async () => {
    const m = await view()
    await m.click(m.find('state-span'))
    const u = new URL(seen.items?.nav?.[0].href ?? '', 'https://console.invalid')
    const from = Number(u.searchParams.get('from'))
    const to = Number(u.searchParams.get('to'))
    // the block of the frame's three points (540 s), whose start is the first point
    expect(from).toBe((at - 600) * 1000)
    expect(to - from).toBeGreaterThanOrEqual(300_000)
  })

  describe.each([
    ['the module is off', () => { seen.modules = [] }],
    ['the Explore grant is missing', () => { seen.has = false }],
    ['the grant is limited to namespaces', () => { seen.grant = ['ns-a'] }],
    ['the panel is of another cluster than the console\'s', () => { seen.current = 'kind-b' }],
  ])('with %s', (_name, off) => {
    it('has no entry that leads to the console, and still asks nothing of the cluster', async () => {
      off()
      const m = await view()
      await m.click(m.find('state-span'))
      // the menu does open (the filters are there whatever the grants), and has no entry to the console
      expect(seen.items).not.toBeNull()
      expect(seen.items?.nav ?? []).toEqual([])
      expect(seen.reads).toBe(0)
    })
  })
})
