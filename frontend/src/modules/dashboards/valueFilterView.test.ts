import { afterEach, describe, expect, it, vi } from 'vitest'

// The view page with its real panel frames and bodies, as valueKindsView.test.ts has them, with the panel reads replaced
// by a recorder of the read each panel asks for (its view text: the query as the store takes it). A filter turned on from a
// heatmap cell's menu must change the read of the panels it reaches, once each, and of no other; the floating chat is told
// the filter's key and operator and never its value, and nothing is sent to the server.

const seen = vi.hoisted(() => ({
  entry: '/dashboards/d-1',
  views: [] as string[],
  items: null as null | { filters?: Array<{ run: () => void; operator: string; key: string; value: string; pressed: boolean; why?: string }> },
  variables: [] as unknown[],
  layers: [] as unknown[],
  reads: 0,
}))

const at = Math.floor(Date.now() / 1000)
const frameOf = (name: string, pod: string, v: number) => ({ refId: 'A', name, labels: { pod }, times: [at - 600, at - 300, at - 60], values: [v, v, v] })
const answer = { frames: [frameOf('a', 'pod-aaa', 1), frameOf('b', 'pod-bbb', 2)], moreSeries: 0, logs: [], logsTruncated: false }

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./usePanelResult', () => ({
  usePanelResult: (_requests: unknown, _enabled: boolean, view?: string) => {
    if (view) seen.views.push(view)
    return { result: answer, loading: false, refreshing: false, unavailable: false }
  },
}))
vi.mock('./WhyEmpty', () => ({ default: () => null }))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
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
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (layer: unknown) => { seen.layers.push(layer) } }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

function dashboard() {
  const q = (expr: string, store?: string) => [{ refId: 'A', expr, ...(store ? { store } : {}) }]
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: 'kind-a' } },
    spec: {
      time: { from: 'now-1h', to: 'now' }, refresh: '', variables: seen.variables,
      panels: {
        h: { kind: 'heatmap', title: 'H', queries: q('up_h') },
        s: { kind: 'state-timeline', title: 'S', queries: q('up_s') },
        t: { kind: 'state-timeline', title: 'T', queries: q('{ } up_t', 'tempo') },
        x: { kind: 'state-timeline', title: 'X', queries: q('up_x'), ext: { 'adhoc.exclude': true } },
      },
      layout: { items: [{ panel: 'h', x: 0, y: 0, w: 6, h: 6 }, { panel: 's', x: 6, y: 0, w: 6, h: 6 }, { panel: 't', x: 12, y: 0, w: 6, h: 6 }, { panel: 'x', x: 18, y: 0, w: 6, h: 6 }] },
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
  seen.entry = '/dashboards/d-1'
  seen.variables = []
  seen.views = []
  seen.items = null
  seen.layers = []
  seen.reads = 0
  vi.restoreAllMocks()
})

async function view() {
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: [seen.entry] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
  await mounted.settle()
  return mounted
}

const pointer = async (m: Mounted, area: ReturnType<Mounted['find']>, type: 'onPointerDown' | 'onPointerUp') => {
  const e = { currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }), setPointerCapture() {} }, pointerId: 1, clientX: 1, clientY: 1, button: 0 }
  const { act } = await import('react')
  await act(async () => { (m.props(area)[type] as (ev: unknown) => void)(e) })
}

// the filters the floating chat's layer names (the layer holds the panels' series too, so only its filters list is read)
const toldFilters = (): string | undefined => /"filters":(\[[^\]]*\])/.exec(JSON.stringify(seen.layers[seen.layers.length - 1] ?? null))?.[1]

const distinct =(token: string) => new Set(seen.views.filter((v) => v.includes(token))).size

describe('a filter turned on from a value menu', () => {
  it('changes the read of the panels it reaches once each and of no other, and the chat is told its key and not its value', async () => {
    const m = await view()
    const area = m.find('heatmap-area')
    await pointer(m, area, 'onPointerDown')
    await pointer(m, area, 'onPointerUp')
    const turnOn = seen.items?.filters?.find((f) => f.operator === '=')
    expect(turnOn).toBeDefined()
    // the menu opening read nothing and changed no read
    expect(['up_h', 'up_s', 'up_t', 'up_x'].map(distinct)).toEqual([1, 1, 1, 1])
    expect(seen.reads).toBe(0)
    const { act } = await import('react')
    await act(async () => { turnOn?.run() })
    await m.settle()
    // the heatmap and the first state timeline reach the filter; the traces one and the one that left it out keep their read
    expect(['up_h', 'up_s', 'up_t', 'up_x'].map(distinct)).toEqual([2, 2, 1, 1])
    expect(seen.reads).toBe(0)
    expect(toldFilters()).toBe('[{"key":"pod","operator":"="}]')
  })

  it('refuses the opposite of a base filter of a hidden ad hoc variable, and shows the base filter itself as on', async () => {
    seen.variables = [{ name: 'f', kind: 'adhoc', hide: 2, ext: { baseFilters: [{ key: 'pod', operator: '=', value: 'pod-aaa' }, { key: 'pod', operator: '=', value: 'pod-bbb' }] } }]
    const m = await view()
    const area = m.find('heatmap-area')
    await pointer(m, area, 'onPointerDown')
    await pointer(m, area, 'onPointerUp')
    const mine = (op: string) => seen.items?.filters?.find((f) => f.key === 'pod' && f.operator === op)
    expect([mine('!=')?.pressed, mine('!=')?.why]).toEqual([false, 'base'])
    expect([mine('=')?.pressed, mine('=')?.why]).toEqual([true, 'base'])
    const { act } = await import('react')
    await act(async () => { mine('!=')?.run() })
    await m.settle()
    expect(distinct('up_h')).toBe(1)
  })

  it('reads the same for a filter an address brings, and tells the chat it', async () => {
    seen.entry = '/dashboards/d-1?filter=pod%7C%3D%7Cpod-aaa'
    await view()
    expect(distinct('up_h')).toBe(1)
    expect(seen.views.find((v) => v.includes('up_h'))).toContain('pod=\\"pod-aaa\\"')
    expect(toldFilters()).toBe('[{"key":"pod","operator":"="}]')
  })
})
