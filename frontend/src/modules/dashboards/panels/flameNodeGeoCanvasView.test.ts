import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Frame } from '../queries'
import type { Panel } from '../model'
import type { PanelResult } from './common'
import { PANEL_BODIES } from './bodies'
import type { CallEdge, CallsAnswer } from './consoleReads'
import { GraphDrawing } from './NodeGraphPanel'
import { endLabels, gridOf, layoutOf, nodeStats, straightPath, NODE_H, NODE_W, LOOSE_GAP } from './nodeGraph'
import { buildTree, callRows, collapseTree, layoutFlame, FLAME_MIN_WIDTH } from './flame/model'
import { FlameMenu } from './flame/FlameParts'
import { geoLegend, geoPoints, panView, scaleBar, zoomView, GEO_SPAN_MIN, WIDTH } from './geomap/geomap'
import { labelPx, linkPreview } from './canvas'
import { groupOf } from '../profiles/model'

// Wave H: the flame graph's views, fold, grey block and sandwich; the node graph's menu, grid, loose boxes and hidden
// boxes; the geomap's zoom, pan, scale and legend; the canvas element's tooltip.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const draw = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, node))
const count = (html: string, s: string) => html.split(s).length - 1

const end = (ns: string, kind: string, name: string) => ({ id: `${ns}/${kind}/${name}`, namespace: ns, kind, name })
const edge = (from: ReturnType<typeof end>, to: ReturnType<typeof end>, extra: Partial<CallEdge> = {}): CallEdge => ({ from, to, sources: ['traces'], requests: 100, errors: 0, error_ratio: 0, ...extra })
const answer = (edges: CallEdge[]): CallsAnswer => ({ available: true, sources: [], paths: [], suspects: [], edges, edges_total: edges.length })

describe('node graph: a box and a line open a menu', () => {
  const web = end('shop', 'Deployment', 'web')
  const api = end('shop', 'Service', 'api')
  const calls = answer([edge(web, api), edge(api, end('shop', 'Pod', 'db-0'), { requests: 5 })])
  it('names the labels a box menu reads its console chips from', () => {
    expect(endLabels(web)).toEqual({ namespace: 'shop' })
    expect(endLabels(api)).toEqual({ namespace: 'shop', service: 'api' })
    expect(endLabels(end('shop', 'Pod', 'db-0'))).toEqual({ namespace: 'shop', pod: 'db-0' })
    expect(endLabels({ outside: 'rds' })).toEqual({})
  })
  it('draws every box and every line as a button that opens a menu, and counts the calls of a box', () => {
    const g = layoutOf(calls, { errorsOnly: false })
    const html = draw(createElement(GraphDrawing, { layout: g, calls }))
    expect(count(html, 'data-testid="nodegraph-node"')).toBe(3)
    expect(count(html, 'data-testid="nodegraph-edge-hit"')).toBe(2)
    expect(count(html, 'aria-haspopup="menu"')).toBe(5)
    const mid = g.nodes.find((n) => n.label === 'api') as (typeof g.nodes)[number]
    expect(nodeStats(g, mid.id)).toMatchObject({ out: 1, in: 1, failing: 0, requests: 105 })
  })
})

describe('node graph: the layered layout is deterministic (N8)', () => {
  const names = ['gateway', 'web', 'api', 'auth', 'db', 'cache', 'queue', 'worker']
  const pairs: [string, string][] = [['gateway', 'web'], ['web', 'api'], ['web', 'auth'], ['api', 'db'], ['api', 'cache'], ['auth', 'db'], ['api', 'queue'], ['queue', 'worker'], ['worker', 'db'], ['db', 'api']]
  const build = (order: [string, string][]) => answer(order.map(([a, b], i) => edge(end('n', 'Deployment', a), end('n', 'Deployment', b), { requests: 10 + i })))
  const spots = (calls: CallsAnswer) => layoutOf(calls, { errorsOnly: false }).nodes.map((n) => [n.id, n.layer, n.x, n.y]).sort()
  it('gives the same coordinates for the same input drawn twice', () => {
    expect(spots(build(pairs))).toEqual(spots(build(pairs)))
    expect(names.length).toBe(8)
  })
  it('gives the same coordinates when the calls come in another order', () => {
    const reversed = [...pairs].reverse()
    const rotated = [...pairs.slice(4), ...pairs.slice(0, 4)]
    expect(spots(build(reversed))).toEqual(spots(build(pairs)))
    expect(spots(build(rotated))).toEqual(spots(build(pairs)))
  })
  it('gives the same coordinates for two boxes that call each other whichever call comes first', () => {
    // a cycle is cut short by the rounds, so the layers it lands on used to follow the order of the calls
    const ab = answer([edge(end('n', 'Deployment', 'x'), end('n', 'Deployment', 'y')), edge(end('n', 'Deployment', 'y'), end('n', 'Deployment', 'x'))])
    const ba = answer([...ab.edges].reverse())
    expect(spots(ba)).toEqual(spots(ab))
  })
})

describe('node graph: the grid, the boxes apart and the hidden boxes', () => {
  it('puts the box with the most calls first on a grid, each box on its own place, and draws a straight line between two boxes', () => {
    const edges = ['a', 'b', 'c', 'd', 'e'].map((n, i) => edge(end('n', 'Deployment', 'hub'), end('n', 'Deployment', n), { requests: 10 * (i + 1) }))
    const g = layoutOf(answer(edges), { errorsOnly: false })
    const grid = gridOf(g)
    expect(grid.nodes[0].id).toBe(g.nodes[0].id)
    expect(new Set(grid.nodes.map((n) => `${n.x},${n.y}`)).size).toBe(g.nodes.length)
    const first = [...grid.nodes].sort((x, y) => nodeStats(grid, y.id).requests - nodeStats(grid, x.id).requests)[0]
    expect(first.label).toBe('hub')
    expect(Math.min(...grid.nodes.map((n) => n.x + n.y))).toBe(0)
    expect(grid.nodes.every((n) => n.layer === g.nodes.find((o) => o.id === n.id)?.layer)).toBe(true)
    const a = grid.nodes[0]
    const b = grid.nodes[1]
    expect(straightPath(a, b)).toMatch(/^M[\d.-]+,[\d.-]+ L[\d.-]+,[\d.-]+$/)
    const html = draw(createElement(GraphDrawing, { layout: g, calls: answer(edges) }))
    expect(html).toContain('data-arrange="layered"')
    expect(html).toContain('data-testid="nodegraph-grid"')
  })
  it('draws a box that only calls itself apart, under the rest, with a title', () => {
    const calls = answer([edge(end('n', 'Deployment', 'x'), end('n', 'Deployment', 'y')), edge(end('n', 'Deployment', 'solo'), end('n', 'Deployment', 'solo'))])
    const g = layoutOf(calls, { errorsOnly: false })
    const solo = g.nodes.find((n) => n.label === 'solo') as (typeof g.nodes)[number]
    const x = g.nodes.find((n) => n.label === 'x') as (typeof g.nodes)[number]
    expect(solo.loose).toBe(true)
    expect(x.loose).toBe(false)
    expect(solo.y).toBeGreaterThanOrEqual(x.y + NODE_H + LOOSE_GAP)
    expect(g.height).toBeGreaterThanOrEqual(solo.y + NODE_H)
    expect(g.width).toBeGreaterThanOrEqual(NODE_W)
    expect(draw(createElement(GraphDrawing, { layout: g, calls }))).toContain('data-testid="nodegraph-loose-title"')
  })
  it('counts the boxes the limit left out and offers them back only where the screen can show them', () => {
    const edges = Array.from({ length: 6 }, (_, i) => edge(end('n', 'Deployment', `s${i}`), end('n', 'Deployment', `t${i}`), { requests: 100 - i }))
    const cut = layoutOf(answer(edges), { errorsOnly: false, maxNodes: 4 })
    expect(cut.hiddenNodes).toBe(12 - 4)
    expect(layoutOf(answer(edges), { errorsOnly: false }).hiddenNodes).toBe(0)
    const html = draw(createElement(GraphDrawing, { layout: cut, calls: answer(edges), onShowHidden: () => undefined }))
    expect(html).toContain('data-testid="nodegraph-hidden-show"')
    expect(draw(createElement(GraphDrawing, { layout: cut, calls: answer(edges) }))).not.toContain('nodegraph-hidden-show')
  })
})

describe('flame graph: a block of narrow frames, folding, the call tree', () => {
  const stacks = [
    { path: ['k8s.io/foo/bar.A', 'k8s.io/foo/bar.B', 'k8s.io/other/baz.C'], weight: 1000 },
    { path: ['k8s.io/foo/bar.A', 'tiny1'], weight: 1 },
    { path: ['k8s.io/foo/bar.A', 'tiny2'], weight: 1 },
  ]
  it('draws the frames too narrow for a pixel as one grey block under their parent', () => {
    const tree = buildTree(stacks)
    const l = layoutFlame(tree, [], 1000)
    expect(l.folded).toBe(2)
    expect(l.rests).toHaveLength(1)
    expect(l.rests[0]).toMatchObject({ path: ['k8s.io/foo/bar.A'], count: 2 })
    const wide = layoutFlame(buildTree([{ path: ['p', 'big'], weight: 400 }, ...Array.from({ length: 8 }, (_, i) => ({ path: ['p', `s${i}`], weight: 0.2 }))]), [], 400)
    expect(wide.rests).toHaveLength(1)
    expect(wide.rests[0]).toMatchObject({ path: ['p'], count: 8, depth: 2 })
    expect(wide.rests[0].w).toBeGreaterThanOrEqual(FLAME_MIN_WIDTH)
  })
  it('folds each run of one package into one frame and keeps every total', () => {
    const tree = buildTree(stacks)
    const all = collapseTree(tree, groupOf, () => true)
    expect(all.total).toBe(tree.total)
    expect(all.children[0].name).toBe('k8s.io/foo/bar')
    expect(all.children[0].children.map((c) => c.name).sort()).toEqual(['k8s.io/other/baz', 'tiny1', 'tiny2'].sort())
    const one = collapseTree(tree, groupOf, (g) => g === 'k8s.io/other/baz')
    expect(one.children[0].name).toBe('k8s.io/foo/bar.A')
    expect(one.total).toBe(tree.total)
  })
  it('lists a call tree a level at a time, only the opened ones open', () => {
    const tree = buildTree(stacks)
    expect(callRows(tree, [], new Set()).map((r) => r.node.name)).toEqual(['k8s.io/foo/bar.A'])
    const open = new Set(['k8s.io/foo/bar.A'])
    const rows = callRows(tree, [], open)
    expect(rows.map((r) => [r.node.name, r.depth])).toEqual([['k8s.io/foo/bar.A', 0], ['k8s.io/foo/bar.B', 1], ['tiny1', 1], ['tiny2', 1]])
    expect(callRows(tree, [], open, 2)).toHaveLength(2)
  })
})

describe('flame graph panel', () => {
  const frame = (name: string, v: number, labels: Record<string, string> = {}): Frame => ({ refId: 'A', name, labels, times: [1], values: [v] })
  const panel: Panel = { kind: 'flamegraph' }
  const render = (frames: Frame[], tableView = false) => {
    const result: PanelResult = { frames, moreSeries: 0, logs: [], logsTruncated: false }
    const Body = PANEL_BODIES.flamegraph
    return draw(createElement(Body, { panel, title: '', result, fromMs: 0, toMs: 1000, tableView }))
  }
  const frames = [frame('main;a;x', 6), frame('main;b', 4)]
  it('offers four views and colouring by package, and a frame opens a menu on a click', () => {
    const html = render(frames)
    for (const v of ['flame', 'table', 'tree', 'split']) expect(html).toContain(`data-testid="flame-view-${v}"`)
    expect(html).toContain('data-testid="flame-colour"')
    expect(html).toContain('data-testid="flame-fold-all"')
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).not.toContain('data-testid="flame-status"')
  })
  it('draws a top table with sortable headers in the table view', () => {
    const html = render(frames, true)
    expect(html).toContain('data-testid="flame-table"')
    expect(html).toContain('data-testid="flame-sort-self"')
    expect(html).toContain('data-testid="flame-sort-total"')
    expect(count(html, 'data-testid="flame-table-row"')).toBe(4)
    expect(html).toContain('aria-sort="descending"')
  })
  it('puts the focus, the sandwich and the fold into the frame menu when the panel gives them', () => {
    const menu = draw(createElement(FlameMenu, { name: 'f', path: ['a', 'f'], onClose: () => undefined, onFocus: () => undefined, onSandwich: () => undefined, group: { label: 'Fold package f', run: () => undefined } }))
    expect(menu).toContain('data-testid="flame-menu-focus"')
    expect(menu).toContain('data-testid="flame-menu-sandwich"')
    expect(menu).toContain('data-testid="flame-menu-group"')
    expect(draw(createElement(FlameMenu, { name: 'f', path: [], onClose: () => undefined }))).not.toContain('flame-menu-focus')
  })
})

describe('geomap: zoom, pan, scale and legend', () => {
  it('zooms between the whole world and a few degrees, about the centre', () => {
    const v = { lat: 10, lon: 20, span: 360 }
    expect(zoomView(v, 'out')).toEqual(v)
    const closer = zoomView(v, 'in')
    expect(closer.span).toBeCloseTo(240)
    expect(closer).toMatchObject({ lat: 10, lon: 20 })
    let z = v
    for (let i = 0; i < 40; i++) z = zoomView(z, 'in')
    expect(z.span).toBe(GEO_SPAN_MIN)
  })
  it('moves the centre against a drag and keeps it inside the world', () => {
    const v = { lat: 0, lon: 0, span: 100 }
    const p = panView(v, WIDTH / 10, 0)
    expect(p.lon).toBeCloseTo(-10)
    expect(panView(v, 0, WIDTH / 10).lat).toBeCloseTo(10)
    expect(panView({ lat: 80, lon: 175, span: 100 }, 0, WIDTH).lat).toBe(85)
    expect(panView({ lat: 80, lon: 175, span: 100 }, -WIDTH, 0).lon).toBe(180)
  })
  it('gives a scale bar of a round distance', () => {
    const b = scaleBar({ lat: 0, lon: 0, span: 360 })
    expect([1, 2, 5].includes(b.km / 10 ** Math.floor(Math.log10(b.km)))).toBe(true)
    expect(b.width).toBeGreaterThan(40)
    expect(b.width).toBeLessThan(260)
    expect(scaleBar({ lat: 0, lon: 0, span: 10 }).km).toBeLessThan(b.km)
  })
  it('lists each colour in use with its count and the threshold it starts at', () => {
    const panel: Panel = { kind: 'geomap', fieldDefaults: { thresholds: { mode: 'absolute', steps: [{ color: 'state-ok', value: null }, { color: 'state-crit', value: 50 }] } } }
    const f = (name: string, v: number): Frame => ({ refId: 'A', name, labels: { lat: '1', lon: '2' }, times: [1], values: [v] })
    const { points } = geoPoints(panel, [f('a', 10), f('b', 60), f('c', 70)])
    expect(geoLegend(panel, points)).toEqual([{ token: 'state-ok', count: 1, from: null }, { token: 'state-crit', count: 2, from: 50 }])
  })
  it('draws the controls, the scale and the legend', () => {
    const frames: Frame[] = [{ refId: 'A', name: 'a', labels: { lat: '1', lon: '2' }, times: [1], values: [1] }]
    const result: PanelResult = { frames, moreSeries: 0, logs: [], logsTruncated: false }
    const html = draw(createElement(PANEL_BODIES.geomap, { panel: { kind: 'geomap' } as Panel, title: '', result, fromMs: 0, toMs: 1000 }))
    for (const id of ['geomap-zoom-in', 'geomap-zoom-out', 'geomap-reset', 'geomap-scale', 'geomap-legend']) expect(html).toContain(`data-testid="${id}"`)
  })
})

describe('canvas: where a link in the tooltip leads', () => {
  it('shows an outside address by its host and a console address by its path without the query', () => {
    expect(linkPreview({ target: { kind: 'external', href: 'https://example.com/a?token=1' } })).toBe('example.com')
    expect(linkPreview({ target: { kind: 'console', path: '/explore?x=1', cluster: 'c' } })).toBe('/explore')
  })
})

describe('labelPx', () => {
  it('keeps a label inside its element', () => {
    expect(labelPx('API', 130, 90)).toBe(28)
    expect(labelPx('Load balancer', 150, 70) * 0.6 * 13).toBeLessThanOrEqual(142)
    expect(labelPx('a very long label that cannot fit', 40, 20)).toBe(8)
  })
})
