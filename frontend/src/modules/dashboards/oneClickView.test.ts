import { afterEach, describe, expect, it, vi } from 'vitest'

import { DOUBLE_CLICK_MS } from './zoom'

// The view page with its real panel frame and a time series or table body: a panel with a one-click link goes to it at a
// click on a point or on a row, with no menu; the chips, buttons and the ⋯ keep their own work, a link the menu would not
// draw (module off, no grant) leaves the click to the menu, and a panel with no such link behaves as before. Nothing is read.

const seen = vi.hoisted(() => ({
  entry: '/dashboards/d-1',
  reads: 0,
  links: [] as Record<string, unknown>[],
  modules: ['dashboards'] as string[],
  menu: null as null | { listTestId?: string; items: { links: { target: { href?: string; path?: string } }[] } },
  menuFor: [] as { testId: string; links: string[] }[],
  navigated: [] as string[],
  clicks: [] as Array<(e: unknown) => void>,
  cursor: { idx: 1, top: 10, left: 10 },
}))

const at = Math.floor(Date.now() / 1000)
const times = [at - 600, at - 300, at - 60]
const answer = { frames: [{ refId: 'A', name: 'web', labels: { pod: 'web-1', namespace: 'ns-a' }, times, values: [1, 5, 9] }], moreSeries: 0, logs: [], logsTruncated: false }

vi.mock('uplot', () => {
  class FakeUPlot {
    static paths = {}
    static pxRatio = 1
    static tzDate = (d: Date) => d
    over = { addEventListener(kind: string, fn: (e: unknown) => void) { if (kind === 'click') seen.clicks.push(fn) }, removeEventListener() {} }
    scales = {}
    cursor = seen.cursor
    bbox = { height: 100 }
    setData() {}
    setScale() {}
    setSeries() {}
    setSize() {}
    setCursor() {}
    redraw() {}
    destroy() {}
    posToVal() { return 5 }
    valToPos() { return 0 }
  }
  return { default: FakeUPlot }
})
vi.mock('uplot/dist/uPlot.min.css', () => ({}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useForcedColors: () => false,
  resolveColor: (c: string) => c,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./usePanelResult', () => ({ usePanelResult: () => ({ result: answer, loading: false, refreshing: false, unavailable: false, readAt: 1, readKey: '1' }) }))
vi.mock('./WhyEmpty', () => ({ default: () => null }))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('./exemplars', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useExemplars: () => null }))
// the menu's own list and its ⋯ need DOM parts the stand-in lacks; what is held here is what each is given
vi.mock('./panels/ValueMenu', async (importActual) => {
  const { createElement: h } = await import('react')
  type Items = { links: { target: { href?: string; path?: string } }[] }
  return {
    ...(await importActual<Record<string, unknown>>()),
    ValueMenu: (props: { listTestId?: string; items: Items }) => {
      seen.menu = props
      return h('div', { 'data-testid': props.listTestId ?? 'value-menu' })
    },
    ValueMenuButton: (props: { testId: string; items: Items }) => h('button', {
      type: 'button',
      'data-testid': props.testId,
      onClick: () => { seen.menuFor.push({ testId: props.testId, links: props.items.links.map((l) => l.target.href ?? l.target.path ?? '') }) },
    }),
  }
})
vi.mock('react-router-dom', async (importActual) => {
  const actual = await importActual<typeof import('react-router-dom')>()
  return { ...actual, useNavigate: () => (to: unknown) => { seen.navigated.push(String(to)) } }
})
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: () => null }))
vi.mock('./ViewMenu', () => ({ default: () => null }))
vi.mock('@/components/ModalFrame', () => ({ ModalFrame: (props: { children?: unknown }) => props.children ?? null }))
vi.mock('./ExportDialog', () => ({ default: () => null }))
vi.mock('./AlertLaneStrip', () => ({ default: () => null }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: seen.modules, known: true }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => null, permissions: {} }) }))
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
  const fieldDefaults = { links: seen.links }
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: 'kind-a' } },
    spec: {
      time: { from: 'now-1h', to: 'now' }, refresh: '', variables: [],
      panels: {
        ts: { kind: 'timeseries', title: 'T', queries: q, fieldDefaults, options: { legend: { showLegend: true, displayMode: 'table', placement: 'bottom', calcs: ['last'] } } },
        tb: { kind: 'table', title: 'B', queries: q, fieldDefaults },
      },
      layout: { items: [{ panel: 'ts', x: 0, y: 0, w: 12, h: 8 }, { panel: 'tb', x: 12, y: 0, w: 12, h: 8 }] },
    },
  }
}

import { act, createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import DashboardViewPage from './DashboardViewPage'
import { ONE_CLICK_WAIT_MS } from './panels/oneClick'

// a row click follows its link once the double-click wait has passed
const waitOut = () => act(async () => { await new Promise((r) => setTimeout(r, ONE_CLICK_WAIT_MS + 40)) })

const external = { title: 'Open ${__field.labels.pod}', url: 'https://example.com/p?v=${__value.raw}&t=${__value.time}', oneClick: true }
const internal = { title: 'Explore', url: '/explore?cluster=kind-a&x=${__value.raw}', oneClick: true }
const other = { title: 'Other', url: 'https://example.com/other' }

let mounted: Mounted | null = null
const open = vi.fn()
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.reads = 0
  seen.links = []
  seen.modules = ['dashboards']
  seen.menu = null
  seen.menuFor = []
  seen.navigated = []
  seen.clicks.length = 0
  seen.cursor.idx = 1
  open.mockReset()
  vi.restoreAllMocks()
})

async function view(links: Record<string, unknown>[]) {
  seen.links = links
  // the plot is made once its box has a size: the stand-in reports one as soon as it observes
  vi.stubGlobal('ResizeObserver', class {
    private cb: (entries: unknown[]) => void
    constructor(cb: (entries: unknown[]) => void) { this.cb = cb }
    observe() { this.cb([{ contentRect: { width: 600, height: 200 } }]) }
    disconnect() {}
  })
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: [seen.entry] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
  await mounted.settle()
  ;(globalThis as unknown as { window: { open: unknown } }).window.open = open
  return mounted
}

const clickPoint = async (idx = 1) => {
  seen.cursor.idx = idx
  // a click on a graph with a zoomable range waits for a second click (the double click zooms out) before it acts
  await act(async () => {
    seen.clicks.at(-1)?.({ clientX: 10, clientY: 10 })
    await new Promise((r) => setTimeout(r, DOUBLE_CLICK_MS + 30))
  })
}
// a node's closest(): it answers for the tag of the element the click landed on, as the browser does for one selector of the list
const closestFor = (tag: string) => ({ closest: (list: string) => (list.split(',').map((s) => s.trim()).includes(tag) ? {} : null) })
type Fake = ReturnType<Mounted['find']>
const within = (root: NonNullable<Fake>, n: unknown): boolean => { for (let at = n as Fake; at; at = at.parentNode) if (at === root) return true; return false }
// a click that lands on `target` and goes up the tree to the row, each node's onClick called as React would, with the node as currentTarget
const bubble = async (m: Mounted, target: NonNullable<Fake>, detail = 1) => {
  const event = (at: NonNullable<Fake>) => ({ target, detail, currentTarget: { contains: (n: unknown) => within(at, n) }, preventDefault() {}, stopPropagation() {} })
  for (let at: Fake = target; at; at = at.parentNode) {
    const onClick = m.props(at).onClick as ((e: unknown) => void) | undefined
    if (onClick) await act(async () => { onClick(event(at as NonNullable<Fake>)) })
    if (at.attributes?.['data-testid'] === 'table-panel-row') break
  }
}
// a click on the row's first cell, as a person's click on text, with the tag it landed on
const rowClick = async (m: Mounted, tag = 'td', detail = 1) => {
  const cell = (m.find('table-panel-row') as NonNullable<Fake>).childNodes[0] as NonNullable<Fake>
  await bubble(m, Object.assign(cell, closestFor(tag)), detail)
}
// a click in a menu drawn in a portal: in React's tree it is under the row, in the page it is not
const portalClick = async (m: Mounted) => {
  const row = m.find('table-panel-row') as NonNullable<Fake>
  const target = closestFor('div')
  await act(async () => { (m.props(row).onClick as (e: unknown) => void)({ target, currentTarget: { contains: (n: unknown) => within(row, n) } }) })
}

describe('a panel with a one-click link, in the view page', () => {
  it('a click on a point goes to the link written from that point, with no menu', async () => {
    const m = await view([external, other])
    await clickPoint(1)
    expect(open).toHaveBeenCalledTimes(1)
    expect(open.mock.calls[0][0]).toBe(`https://example.com/p?v=5&t=${times[1] * 1000}`)
    expect(open.mock.calls[0][1]).toBe('_blank')
    expect(m.find('timeseries-point-menu')).toBeNull()
    expect(seen.navigated).toEqual([])
    expect(seen.reads).toBe(0)
  })

  it('acts on the point that was clicked, not on where the pointer is when the click acts', async () => {
    await view([external, other])
    seen.cursor.idx = 1
    await act(async () => {
      seen.clicks.at(-1)?.({ clientX: 10, clientY: 10 })
      // the pointer moves to another sample while the click waits for a second one
      seen.cursor.idx = 3
      await new Promise((r) => setTimeout(r, DOUBLE_CLICK_MS + 30))
    })
    expect(open).toHaveBeenCalledTimes(1)
    expect(open.mock.calls[0][0]).toBe(`https://example.com/p?v=5&t=${times[1] * 1000}`)
  })

  it('a console link goes through the router in the same tab', async () => {
    const m = await view([internal])
    await clickPoint(2)
    expect(seen.navigated).toEqual(['/explore?cluster=kind-a&x=9'])
    expect(open).not.toHaveBeenCalled()
    expect(m.find('timeseries-point-menu')).toBeNull()
  })

  it('the legend ⋯ of the series still holds every link, for the menu', async () => {
    await view([external, other])
    const legend = seen.menuFor.length
    expect(legend).toBe(0)
    const m = mounted as Mounted
    await m.click(m.find('timeseries-row-menu'))
    expect(seen.menuFor.at(-1)?.links).toHaveLength(2)
    expect(open).not.toHaveBeenCalled()
  })

  it('a link the menu would not draw (module off) leaves the click to the menu: nothing is followed', async () => {
    seen.modules = []
    const m = await view([internal])
    await clickPoint(1)
    expect(seen.navigated).toEqual([])
    expect(open).not.toHaveBeenCalled()
    // the menu opens as it did before this link existed, with no link in it
    expect(m.find('timeseries-point-menu')).not.toBeNull()
    expect(seen.menu?.items.links).toEqual([])
  })

  it('with another link the menu would draw, a blocked one-click link opens the menu', async () => {
    seen.modules = []
    const m = await view([internal, other])
    await clickPoint(1)
    expect(seen.navigated).toEqual([])
    expect(open).not.toHaveBeenCalled()
    expect(m.find('timeseries-point-menu')).not.toBeNull()
    expect(seen.menu?.items.links.map((l) => l.target.href)).toEqual(['https://example.com/other'])
  })

  it('without a one-click link a click on a point opens the menu as before', async () => {
    const m = await view([{ ...external, oneClick: undefined }, other])
    await clickPoint(1)
    expect(open).not.toHaveBeenCalled()
    expect(seen.navigated).toEqual([])
    expect(m.find('timeseries-point-menu')).not.toBeNull()
    expect(seen.menu?.items.links).toHaveLength(2)
  })

  it('a click on a table row follows the link', async () => {
    const m = await view([external, other])
    await rowClick(m)
    await waitOut()
    expect(open).toHaveBeenCalledTimes(1)
    expect(String(open.mock.calls[0][0])).toContain('https://example.com/p?v=9')
    expect(seen.reads).toBe(0)
  })

  it('a click waits out the double click: it follows nothing before the wait and follows once after it', async () => {
    const m = await view([external, other])
    await rowClick(m)
    expect(open).not.toHaveBeenCalled()
    await waitOut()
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('a double click on a word (a second click inside the wait) follows nothing, then or later', async () => {
    const m = await view([external, other])
    await rowClick(m, 'td', 1)
    await rowClick(m, 'td', 2)
    await waitOut()
    expect(open).not.toHaveBeenCalled()
    expect(seen.navigated).toEqual([])
    // a single click after it follows again
    await rowClick(m)
    await waitOut()
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('text selected by the time the wait is over keeps the click from following', async () => {
    const m = await view([external, other])
    const win = globalThis as unknown as { window: { getSelection?: () => { toString(): string } } }
    await rowClick(m)
    win.window.getSelection = () => ({ toString: () => 'web-1' })
    await waitOut()
    delete win.window.getSelection
    expect(open).not.toHaveBeenCalled()
  })

  it('a table that goes away takes its waiting click with it', async () => {
    const m = await view([external, other])
    await rowClick(m)
    await m.unmount()
    mounted = null
    await waitOut()
    expect(open).not.toHaveBeenCalled()
  })

  it('a click that ends a selection of text, or sits in a menu drawn in a portal, follows nothing', async () => {
    const m = await view([external, other])
    const win = globalThis as unknown as { window: { getSelection?: () => { toString(): string } } }
    win.window.getSelection = () => ({ toString: () => 'web-1' })
    await rowClick(m)
    expect(open).not.toHaveBeenCalled()
    win.window.getSelection = () => ({ toString: () => '' })
    await portalClick(m)
    expect(open).not.toHaveBeenCalled()
    await rowClick(m)
    await waitOut()
    expect(open).toHaveBeenCalledTimes(1)
    delete win.window.getSelection
  })

  it('a click on a console link of a row goes through the router', async () => {
    const m = await view([internal])
    await rowClick(m)
    await waitOut()
    expect(seen.navigated).toEqual(['/explore?cluster=kind-a&x=9'])
  })

  it('a click on a chip, a button or the ⋯ of a row follows nothing', async () => {
    const m = await view([external, other])
    const chip = m.find('table-cell-link')
    expect(chip).not.toBeNull()
    // the chip's own click, which goes on up to the row
    await bubble(m, Object.assign(chip as NonNullable<Fake>, closestFor('button')))
    // a link, a field and a label of the row do their own work as well; 'a' is no match for 'textarea' or 'label'
    for (const tag of ['a', 'input', 'textarea', 'label', 'select']) await rowClick(m, tag)
    expect(open).not.toHaveBeenCalled()
    expect(seen.navigated).toEqual([])
    // the ⋯ is given every link of the row, the one-click link among them
    await m.click(m.find('table-row-menu'))
    expect(seen.menuFor.at(-1)?.links).toHaveLength(2)
    expect(open).not.toHaveBeenCalled()
  })

  it('a link the menu would not draw leaves a row click alone', async () => {
    seen.modules = []
    const m = await view([internal])
    await rowClick(m)
    expect(seen.navigated).toEqual([])
    expect(open).not.toHaveBeenCalled()
  })

  it('a table without a one-click link does nothing at a row click', async () => {
    const m = await view([{ ...external, oneClick: undefined }])
    await rowClick(m)
    expect(open).not.toHaveBeenCalled()
    expect(String(m.props(m.find('table-panel-row')).className)).not.toContain('cursor-pointer')
  })

  it('a row with a one-click link says so with the pointer', async () => {
    const m = await view([external])
    expect(String(m.props(m.find('table-panel-row')).className)).toContain('cursor-pointer')
  })
})
