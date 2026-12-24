import { afterEach, describe, expect, it, vi } from 'vitest'

import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'
import type { Frame } from './queries'
import type { PanelResult } from './panels/common'
import type { Panel } from './model'
import type { CallEdge, CallsAnswer } from './panels/consoleReads'

// Wave H, with the repository's hook stand-ins: what a click does in the flame graph panel (menu, sandwich, fold, views, sort)
// and in the node graph (menu on a box, highlight, grid, hidden boxes).

vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => `${key}|${JSON.stringify(o ?? {})}` }),
}))

import FlameGraphPanel from './panels/FlameGraphPanel'
import { FlameMenu } from './panels/flame/FlameParts'
import { GraphDrawing } from './panels/NodeGraphPanel'
import { layoutOf } from './panels/nodeGraph'
import { ValueMenu } from './panels/ValueMenu'

afterEach(() => fakeUnmount())

type El = { type: unknown; props: Record<string, any> }
const find = (tree: unknown, match: (p: Record<string, any>, type: unknown) => boolean): El[] => elementsOf(tree, match) as El[]
const byId = (tree: unknown, id: string) => find(tree, (p) => p['data-testid'] === id)
const rectNamed = (tree: unknown, name: string) => find(tree, (p) => p['data-testid'] === 'flame-rect' && String(p['aria-label']).includes(`"name":"${name}"`))[0]

const frame = (name: string, v: number): Frame => ({ refId: 'A', name, labels: {}, times: [1], values: [v] })
const stacks = [frame('pkg.one;pkg.two;other.leaf', 6), frame('pkg.one;pkg.two', 2), frame('pkg.one;solo.b', 4)]
const panel: Panel = { kind: 'flamegraph' }
const render = () => {
  const result: PanelResult = { frames: stacks, moreSeries: 0, logs: [], logsTruncated: false }
  return fakeRender(() => FlameGraphPanel({ panel, title: '', result, fromMs: 0, toMs: 1000, tableView: false }))
}
const menu = (tree: unknown) => find(tree, (_p, type) => type === FlameMenu)
// a pill is a small component of the panel: found by its name and the test id it is given
const pill = (tree: unknown, id: string) => find(tree, (p, type) => (type as { name?: string }).name === 'Pill' && p.testId === id)

describe('flame graph panel: click, sandwich, fold, views, sort', () => {
  it('opens a menu with show-alone, sandwich and fold on a click, and shows the frame alone from it', () => {
    let tree = render()
    rectNamed(tree, 'pkg.two').props.onClick({ shiftKey: false })
    tree = render()
    const m = menu(tree)[0]
    expect(m.props.path).toEqual(['pkg.one', 'pkg.two'])
    expect(typeof m.props.onFocus).toBe('function')
    expect(m.props.group.label).toContain('dashboards.flame.collapseGroup')
    m.props.onFocus(['pkg.one', 'pkg.two'])
    tree = render()
    expect(pill(tree, 'flame-pill-focus')).toHaveLength(1)
    pill(tree, 'flame-pill-focus')[0].props.onClear()
    tree = render()
    expect(pill(tree, 'flame-pill-focus')).toHaveLength(0)
  })

  it('draws the sandwich of a frame under the graph and takes it away with its pill', () => {
    let tree = render()
    expect(byId(tree, 'flame-sandwich')).toHaveLength(0)
    rectNamed(tree, 'pkg.two').props.onClick({ shiftKey: false })
    tree = render()
    menu(tree)[0].props.onSandwich('pkg.two')
    tree = render()
    expect(byId(tree, 'flame-sandwich')).toHaveLength(1)
    expect(byId(tree, 'flame-callers')).toHaveLength(1)
    expect(byId(tree, 'flame-callees')).toHaveLength(1)
    expect(pill(tree, 'flame-pill-sandwich')).toHaveLength(1)
    pill(tree, 'flame-pill-sandwich')[0].props.onClear()
    tree = render()
    expect(byId(tree, 'flame-sandwich')).toHaveLength(0)
  })

  it('draws the sandwich in the table view too when a name in the table is pressed', () => {
    const result: PanelResult = { frames: stacks, moreSeries: 0, logs: [], logsTruncated: false }
    const renderTable = () => fakeRender(() => FlameGraphPanel({ panel, title: '', result, fromMs: 0, toMs: 1000, tableView: true }))
    const table = (tree: unknown) => find(tree, (_p, type) => (type as { name?: string }).name === 'TopTable')
    let tree = renderTable()
    expect(table(tree)).toHaveLength(1)
    expect(byId(tree, 'flame-sandwich')).toHaveLength(0)
    table(tree)[0].props.onPick('pkg.two')
    tree = renderTable()
    expect(table(tree)).toHaveLength(1)
    expect(byId(tree, 'flame-sandwich')).toHaveLength(1)
    byId(tree, 'flame-sandwich-close')[0].props.onClick()
    tree = renderTable()
    expect(byId(tree, 'flame-sandwich')).toHaveLength(0)
  })

  it('folds every package into one frame each and unfolds them again', () => {
    let tree = render()
    expect(rectNamed(tree, 'pkg.one')).toBeDefined()
    byId(tree, 'flame-fold-all')[0].props.onClick()
    tree = render()
    expect(rectNamed(tree, 'pkg')).toBeDefined()
    expect(rectNamed(tree, 'pkg.one')).toBeUndefined()
    byId(tree, 'flame-fold-all')[0].props.onClick()
    tree = render()
    expect(rectNamed(tree, 'pkg.one')).toBeDefined()
  })

  it('keeps one package in colour from the colour legend, or leaves it faint, and drops the filter on a second press', () => {
    const faint = (tree: unknown) => find(tree, (p, type) => type === 'rect' && p.fillOpacity === 0.25).length
    let tree = render()
    expect(byId(tree, 'flame-legend')).toHaveLength(0)
    byId(tree, 'flame-colour')[0].props.onClick()
    tree = render()
    expect(byId(tree, 'flame-legend-item').map((i) => i.props['data-group'])).toEqual(['other', 'solo', 'pkg'])
    expect(faint(tree)).toBe(0)
    byId(tree, 'flame-legend-only')[2].props.onClick()
    tree = render()
    expect(faint(tree)).toBe(3)
    expect(byId(tree, 'flame-legend-only')[2].props.pressed).toBe(true)
    expect(pill(tree, 'flame-pill-package')).toHaveLength(1)
    byId(tree, 'flame-legend-only')[2].props.onClick()
    tree = render()
    expect(faint(tree)).toBe(0)
    byId(tree, 'flame-legend-out')[2].props.onClick()
    tree = render()
    expect(faint(tree)).toBe(2)
  })

  it('folds one package from the frame menu', () => {
    let tree = render()
    rectNamed(tree, 'pkg.two').props.onClick({ shiftKey: false })
    tree = render()
    menu(tree)[0].props.group.run()
    tree = render()
    expect(rectNamed(tree, 'pkg')).toBeDefined()
    expect(rectNamed(tree, 'solo.b')).toBeDefined()
    expect(pill(tree, 'flame-pill-fold')).toHaveLength(1)
  })

  it('switches the view and sorts the top table by the header pressed', () => {
    const named = (tree: unknown, name: string) => find(tree, (_p, type) => (type as { name?: string }).name === name)
    let tree = render()
    expect(byId(tree, 'flame-svg')).toHaveLength(1)
    expect(named(tree, 'TopTable')).toHaveLength(0)
    byId(tree, 'flame-views')[0].props.onValueChange('tree')
    tree = render()
    expect(named(tree, 'CallTree')).toHaveLength(1)
    expect(byId(tree, 'flame-svg')).toHaveLength(0)
    byId(tree, 'flame-views')[0].props.onValueChange('split')
    tree = render()
    expect(byId(tree, 'flame-svg')).toHaveLength(1)
    expect(named(tree, 'TopTable')).toHaveLength(1)
    expect(named(tree, 'TopTable')[0].props.sortBy).toBe('self')
    named(tree, 'TopTable')[0].props.onSort('total')
    tree = render()
    expect(named(tree, 'TopTable')[0].props.sortBy).toBe('total')
  })
})

describe('node graph: menu on a box, highlight, grid, hidden boxes', () => {
  const end = (name: string) => ({ id: `n/Deployment/${name}`, namespace: 'n', kind: 'Deployment', name })
  const edge = (a: string, b: string, requests = 10): CallEdge => ({ from: end(a), to: end(b), sources: ['traces'], requests, errors: 0, error_ratio: 0 })
  const calls: CallsAnswer = { available: true, sources: [], paths: [], suspects: [], edges: [edge('web', 'api'), edge('api', 'db'), edge('x', 'y')], edges_total: 3 }
  const layout = layoutOf(calls, { errorsOnly: false })
  const draw = (extra: Record<string, unknown> = {}, l = layout) => fakeRender(() => GraphDrawing({ layout: l, calls, ...extra }))
  const menus = (tree: unknown) => find(tree, (_p, type) => type === ValueMenu)

  it('opens a menu on a box click, and its entry dims the boxes that are not its neighbours', () => {
    let tree = draw()
    const nodes = byId(tree, 'nodegraph-node')
    const api = nodes.find((n) => String(n.props['aria-label']).includes('"name":"api"')) as El
    api.props.onClick({ clientX: 5, clientY: 6 })
    tree = draw()
    expect(menus(tree)).toHaveLength(1)
    menus(tree)[0].props.entries[0].onSelect()
    tree = draw()
    const opacity = (name: string) => (byId(tree, 'nodegraph-node').find((n) => String(n.props['aria-label']).includes(`"name":"${name}"`)) as El).props.opacity
    expect(opacity('api')).toBe(1)
    expect(opacity('web')).toBe(1)
    expect(opacity('db')).toBe(1)
    expect(opacity('x')).toBe(0.35)
    expect(byId(tree, 'nodegraph-unpick')).toHaveLength(1)
  })

  it('lights a box and its neighbours while the pointer or the focus is on it, and back to all when it leaves', () => {
    const opacityOf = (tree: unknown, name: string) => (byId(tree, 'nodegraph-node').find((n) => String(n.props['aria-label']).includes(`"name":"${name}"`)) as El).props.opacity
    let tree = draw()
    expect(['web', 'api', 'db', 'x', 'y'].map((n) => opacityOf(tree, n))).toEqual([1, 1, 1, 1, 1])
    const web = byId(tree, 'nodegraph-node').find((n) => String(n.props['aria-label']).includes('"name":"web"')) as El
    web.props.onPointerEnter({ clientX: 0, clientY: 0 })
    tree = draw()
    expect(['web', 'api', 'db', 'x', 'y'].map((n) => opacityOf(tree, n))).toEqual([1, 1, 0.35, 0.35, 0.35])
    const hit = byId(tree, 'nodegraph-edge-hit')
    expect(hit.length).toBe(3)
    byId(tree, 'nodegraph-node')[0].props.onPointerLeave()
    tree = draw()
    expect(['web', 'api', 'db', 'x', 'y'].map((n) => opacityOf(tree, n))).toEqual([1, 1, 1, 1, 1])
    const xy = byId(tree, 'nodegraph-edge-hit')[2]
    xy.props.onFocus()
    tree = draw()
    expect(['web', 'x', 'y'].map((n) => opacityOf(tree, n))).toEqual([0.35, 1, 1])
    xy.props.onBlur()
  })

  it('follows the pointer with a balloon that names the box, its health and its calls, or the line and its numbers', () => {
    let tree = draw()
    expect(byId(tree, 'nodegraph-tip')).toHaveLength(0)
    const api = byId(tree, 'nodegraph-node').find((n) => String(n.props['aria-label']).includes('"name":"api"')) as El
    api.props.onPointerEnter({ clientX: 30, clientY: 40 })
    tree = draw()
    const lines = (find(byId(tree, 'nodegraph-tip')[0], (p) => typeof p.children === 'string' && String(p.children).length > 0)).map((e) => String(e.props.children))
    expect(lines[0]).toBe('api (Deployment)')
    expect(lines.join(' ')).toContain('"namespace":"n"')
    expect(lines.join(' ')).toContain('dashboards.lists.graph.tip.health.ok')
    expect(lines.join(' ')).toContain('"out":1,"into":1')
    expect(byId(tree, 'nodegraph-tip')[0].props).toMatchObject({ x: 42, y: 52 })
    api.props.onPointerLeave()
    tree = draw()
    expect(byId(tree, 'nodegraph-tip')).toHaveLength(0)
    byId(tree, 'nodegraph-edge-hit')[0].props.onPointerEnter({ clientX: 0, clientY: 0 })
    tree = draw()
    const edgeLines = find(byId(tree, 'nodegraph-tip')[0], (p) => typeof p.children === 'string').map((e) => String(e.props.children))
    expect(edgeLines.some((l) => l.includes('graph.edgeCalls') && l.includes('"from":"web"') && l.includes('"to":"api"'))).toBe(true)
    expect(edgeLines.length).toBeGreaterThan(1)
  })

  it('opens a menu on a line, and the keys Enter and Space open it too', () => {
    let tree = draw()
    byId(tree, 'nodegraph-edge-hit')[0].props.onClick({ clientX: 1, clientY: 2 })
    tree = draw()
    expect(menus(tree)).toHaveLength(1)
    menus(tree)[0].props.onClose(false)
    tree = draw()
    expect(menus(tree)).toHaveLength(0)
    const key = { key: 'Enter', preventDefault: vi.fn(), currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }) } }
    byId(tree, 'nodegraph-node')[0].props.onKeyDown(key)
    tree = draw()
    expect(menus(tree)).toHaveLength(1)
    expect(key.preventDefault).toHaveBeenCalled()
  })

  it('offers the service map of the namespace as a real link only where the person may open the namespace', () => {
    const open = (extra: Record<string, unknown>) => {
      let tree = draw(extra)
      byId(tree, 'nodegraph-node')[0].props.onClick({ clientX: 1, clientY: 2 })
      tree = draw(extra)
      return menus(tree)[0].props.entries as { key: string; href?: string; onSelect?: () => void }[]
    }
    // a workload's box also offers its App map (from the box's own namespace, kind and name), whoever may open the namespace
    const bare = open({})
    expect(bare.map((e) => e.key)).toEqual(['pick', 'appmap'])
    expect(bare[1].href).toBe('/app-map?namespace=n&kind=Deployment&name=api')
    fakeUnmount()
    const itemsFor = () => ({ chips: [{ kind: 'Namespace', name: 'n&x', label: 'namespace' }], links: [] }) as never
    const entries = open({ itemsFor, cluster: 'east 1' })
    expect(entries.map((e) => e.key)).toEqual(['pick', 'servicemap', 'appmap'])
    expect(entries[1].href).toBe('/service-map?namespace=n%26x&cluster=east%201')
    expect(entries[1].onSelect).toBeUndefined()
    expect(entries[2].href).toBe('/app-map?namespace=n&kind=Deployment&name=api&cluster=east+1')
  })

  it('keeps a picked line on the same line when the server answers its calls in another order', () => {
    const opacityOf = (tree: unknown, name: string) => (byId(tree, 'nodegraph-node').find((n) => String(n.props['aria-label']).includes(`"name":"${name}"`)) as El).props.opacity
    const again = layoutOf({ ...calls, edges: [...calls.edges].reverse() }, { errorsOnly: false })
    expect(again.edges.map((e) => e.key).sort()).toEqual(layout.edges.map((e) => e.key).sort())
    expect(layout.edges.map((e) => `${e.from}>${e.to}`)).not.toEqual(again.edges.map((e) => `${e.from}>${e.to}`))
    let tree = draw()
    byId(tree, 'nodegraph-edge-hit')[2].props.onClick({ clientX: 1, clientY: 2 })
    tree = draw()
    menus(tree)[0].props.entries[0].onSelect()
    tree = draw({}, again)
    expect(['web', 'x', 'y'].map((n) => opacityOf(tree, n))).toEqual([0.35, 1, 1])
  })

  it('lays the boxes out on a grid when asked', () => {
    let tree = draw()
    const before = byId(tree, 'nodegraph-node').map((n) => n.props.transform)
    byId(tree, 'nodegraph-grid')[0].props.onClick()
    tree = draw()
    expect(byId(tree, 'nodegraph-grid')[0].props['data-arrange']).toBe('grid')
    expect(byId(tree, 'nodegraph-node').map((n) => n.props.transform)).not.toEqual(before)
  })

  it('brings the hidden boxes back through the mark the screen gives', () => {
    const cut = layoutOf({ ...calls, edges: [edge('a', 'b', 100), edge('c', 'd', 50), edge('e', 'f', 1)], edges_total: 3 }, { errorsOnly: false, maxNodes: 4 })
    const onShowHidden = vi.fn()
    const tree = draw({ onShowHidden }, cut)
    byId(tree, 'nodegraph-hidden-show')[0].props.onClick()
    expect(onShowHidden).toHaveBeenCalledTimes(1)
  })
})
