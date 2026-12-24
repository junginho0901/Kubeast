import { afterEach, describe, expect, it, vi } from 'vitest'

// The view page with its real panel frames and panel bodies: a panel whose body draws a value menu is given the page's
// environment, so a gauge with one link goes there at a click and a heatmap cell or a state block opens its menu. The
// reads, the pickers and the page's parts around the panels are replaced; nothing is read when a menu opens.

const seen = vi.hoisted(() => ({
  entry: '/dashboards/d-1',
  reads: 0,
  panels: {} as Record<string, unknown>,
  choose: null as unknown,
  menu: null as null | { onClose: (restore: boolean) => void },
}))

const link = { title: 'open ${__field.labels.pod}', url: 'https://example.com/p?x=${__field.labels.pod}' }
const at = Math.floor(Date.now() / 1000)
const frameWith = (name: string, labels: Record<string, string>, v: number) => ({ refId: name, name, labels, times: [at - 600, at - 300, at - 60], values: [v, v, v] })
const frameOf = (name: string, pod: string, v: number) => ({ ...frameWith(name, { pod }, v), refId: 'A' })
const baseFrames = [frameOf('a', 'a', 1), frameOf('b', 'b', 2)]
const answer = { frames: baseFrames, moreSeries: 0, logs: [], logsTruncated: false }

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useBox: () => [{ current: null }, { width: 0, height: 0 }],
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
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('./exemplars', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useExemplars: () => null }))
// the menu's own list needs DOM parts the stand-in lacks; what is held here is that it opens
vi.mock('./panels/ValueMenu', async (importActual) => {
  const { createElement: h } = await import('react')
  return {
    ...(await importActual<Record<string, unknown>>()),
    ValueMenu: (props: { listTestId?: string; onClose: (restore: boolean) => void; items: { links: { target: { kind: string; href?: string; path?: string } }[] } }) => {
      seen.menu = props
      return h('div', { 'data-testid': props.listTestId ?? 'value-menu', 'data-links': props.items.links.map((l) => l.target.href ?? l.target.path).join(' ') })
    },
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
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

function dashboard() {
  const q = [{ refId: 'A', expr: 'up' }]
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: 'kind-a' } },
    spec: {
      time: { from: 'now-1h', to: 'now' }, refresh: '', variables: [],
      panels: {
        g: { kind: 'gauge', title: 'G', queries: q, fieldDefaults: { links: [link] } },
        h: { kind: 'heatmap', title: 'H', queries: q, fieldDefaults: { links: [link] } },
        s: { kind: 'state-timeline', title: 'S', queries: q, fieldDefaults: { links: [link] } },
        hi: { kind: 'histogram', title: 'Hi', queries: q, fieldDefaults: { links: [link] } },
        cs: { kind: 'candlestick', title: 'Cs', queries: q, fieldDefaults: { links: [link] } },
        gm: { kind: 'geomap', title: 'Gm', queries: q, fieldDefaults: { links: [link] } },
      },
      layout: { items: [{ panel: 'g', x: 0, y: 0, w: 8, h: 6 }, { panel: 'h', x: 8, y: 0, w: 8, h: 6 }, { panel: 's', x: 16, y: 0, w: 8, h: 6 }, { panel: 'hi', x: 0, y: 6, w: 8, h: 6 }, { panel: 'cs', x: 8, y: 6, w: 8, h: 6 }, { panel: 'gm', x: 16, y: 6, w: 8, h: 6 }] },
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
  seen.reads = 0
  seen.menu = null
  answer.frames = baseFrames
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

describe('the view page with its panels drawn', () => {
  it('a gauge with one link goes there at once', async () => {
    const m = await view()
    const open = vi.fn()
    ;(globalThis as unknown as { window: { open: unknown } }).window.open = open
    await m.click(m.find('stat-tile-menu'))
    expect(open).toHaveBeenCalledTimes(1)
    expect(String(open.mock.calls[0][0])).toContain('https://example.com/p')
    expect(seen.reads).toBe(0)
  })

  it('a click on a heatmap cell opens its menu', async () => {
    const m = await view()
    expect(m.find('heatmap-cell-menu-list')).toBeNull()
    const area = m.find('heatmap-area')
    await pointer(m, area, 'onPointerDown')
    await pointer(m, area, 'onPointerUp')
    expect(m.find('heatmap-cell-menu')).not.toBeNull()
    expect(seen.reads).toBe(0)
  })

  const marks = (m: Mounted, kind: string) => m.findAll((n) => n.attributes?.['data-menu'] === kind)
  const linksOf = (m: Mounted, menuId: string) => m.find(menuId)?.attributes['data-links'] ?? ''

  it('a click on a histogram bar of the second series gives that series\' link', async () => {
    const m = await view()
    const bars = marks(m, 'bar')
    expect(bars.length).toBe(2)
    expect(m.find('histogram-bar-menu')).toBeNull()
    await m.click(bars[1])
    expect(linksOf(m, 'histogram-bar-menu')).toContain('x=b')
    expect(linksOf(m, 'histogram-bar-menu')).not.toContain('x=a')
    expect(seen.reads).toBe(0)
  })

  it('a click on a candle gives the links of the series named close', async () => {
    answer.frames = [frameWith('open', { pod: 'o' }, 1), frameWith('high', { pod: 'h' }, 3), frameWith('low', { pod: 'l' }, 0), frameWith('close', { pod: 'c' }, 2)]
    const m = await view()
    const candles = marks(m, 'candle')
    expect(candles.length).toBeGreaterThan(0)
    await m.click(candles[0])
    expect(linksOf(m, 'candlestick-candle-menu')).toContain('x=c')
    expect(seen.reads).toBe(0)
  })

  it('a geomap point opened with Enter gives its own series\' link, and the focus goes back to it on Escape', async () => {
    answer.frames = [frameWith('seoul', { lat: '37.5', lon: '127', pod: 's' }, 1), frameWith('tokyo', { lat: '35.7', lon: '139.7', pod: 't' }, 2)]
    const m = await view()
    const points = marks(m, 'point')
    expect(points.length).toBe(2)
    expect(m.props(points[0]).tabIndex).toBe(0)
    expect(m.props(points[1]).tabIndex).toBe(-1)
    const focus = vi.fn()
    const key = { key: 'Enter', preventDefault() {}, currentTarget: { focus, getBoundingClientRect: () => ({ left: 0, top: 0, width: 4, height: 4 }) } }
    const { act } = await import('react')
    await act(async () => { (m.props(points[1]).onKeyDown as (e: unknown) => void)(key) })
    expect(linksOf(m, 'geomap-marker-menu')).toContain('x=t')
    expect(seen.reads).toBe(0)
    await act(async () => { seen.menu?.onClose(true) })
    expect(focus).toHaveBeenCalledTimes(1)
    expect(m.find('geomap-marker-menu')).toBeNull()
  })

  it('a click on a state block opens its menu', async () => {
    const m = await view()
    const span = m.find('state-span')
    expect(span).not.toBeNull()
    await m.click(span)
    expect(m.find('state-span-menu')).not.toBeNull()
    expect(seen.reads).toBe(0)
  })
})
