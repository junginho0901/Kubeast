import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import type { Frame } from './queries'
import type { PanelResult } from './panels/common'
import type { Panel } from './model'
import { isDrawn } from './model'
import { PANEL_BODIES } from './panels/bodies'
import { buildTree, FLAME_MAX_RECTS, hasStacks, layoutFlame, nameToken, nodeAt, pathOf, stacksOf, treeOfSpans } from './panels/flame/model'
import { readCanvas, CANVAS_MAX } from './panels/canvas'
import { geoPoints, landPath, project, viewOf, GEO_MAX } from './panels/geomap/geomap'
import { WORLD_LAND } from './panels/geomap/worldLand'
import { shapeOfFrames, suggestKinds } from './edit/viz/suggest'
import { suggestionsFor } from './edit/viz/shape'
import { startSize } from './edit/layoutEdit'

// The flame graph, canvas and geomap panels (6-11, 6-12, 6-13): what each reads from the answer, what it leaves out, and
// that none of them asks for anything the other panels do not.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const frame = (name: string, v: number, labels: Record<string, string> = {}): Frame => ({ refId: 'A', name, labels, times: [1], values: [v] })
const draw = (panel: Panel, frames: Frame[], tableView = false) => {
  const result: PanelResult = { frames, moreSeries: 0, logs: [], logsTruncated: false }
  const Body = PANEL_BODIES[panel.kind]
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(Body, { panel, title: '', result, fromMs: 0, toMs: 1000, tableView })))
}
const count = (html: string, s: string) => html.split(s).length - 1

describe('registration', () => {
  it('draws the three kinds with a body each, and sizes them', () => {
    for (const k of ['flamegraph', 'canvas', 'geomap']) {
      expect(isDrawn(k)).toBe(true)
      expect(PANEL_BODIES[k]).toBeTypeOf('function')
      expect(startSize(k).w).toBeGreaterThan(0)
    }
  })
})

describe('flame graph tree and layout', () => {
  const stacks = [
    { path: ['main', 'a', 'x'], weight: 6 },
    { path: ['main', 'a'], weight: 2 },
    { path: ['main', 'b'], weight: 4 },
    { path: ['main', 'b'], weight: 0 },
    { path: [], weight: 9 },
    { path: ['main', 'c'], weight: Number.NaN },
  ]
  const tree = buildTree(stacks)

  it('adds the stacks into one tree, widest child first, and drops what has no weight or no path', () => {
    expect(tree.total).toBe(12)
    expect(tree.children.map((c) => c.name)).toEqual(['main'])
    const main = tree.children[0]
    expect(main.children.map((c) => [c.name, c.total, c.self])).toEqual([['a', 8, 2], ['b', 4, 4]])
    expect(nodeAt(tree, ['main', 'a', 'x'])?.self).toBe(6)
    expect(nodeAt(tree, ['nope'])).toBeNull()
  })

  it('lays rows by depth with widths in proportion to the weight, and focus makes a node the whole width', () => {
    const l = layoutFlame(tree, [], 1200)
    const by = (n: string) => l.rects.find((r) => r.node.name === n)
    expect(by('all')?.w).toBe(1200)
    expect(by('a')?.w).toBeCloseTo(800)
    expect(by('b')?.x).toBeCloseTo(800)
    expect(l.depth).toBe(3)
    const f = layoutFlame(tree, ['main', 'a'], 1000)
    expect(f.rects[0].node.name).toBe('a')
    expect(f.rects[0].w).toBe(1000)
    expect(f.rects.find((r) => r.node.name === 'x')?.w).toBeCloseTo(750)
  })

  it('marks a search hit without moving anything, and leaves out frames narrower than a pixel', () => {
    const l = layoutFlame(tree, [], 1200, 'X')
    expect(l.rects.filter((r) => r.hit).map((r) => r.node.name)).toEqual(['x'])
    const thin = buildTree([{ path: ['big'], weight: 1_000_000 }, { path: ['tiny'], weight: 1 }])
    const t = layoutFlame(thin, [], 1000)
    expect(t.rects.map((r) => r.node.name)).toEqual(['all', 'big'])
    expect(t.folded).toBe(1)
  })

  it('draws at most FLAME_MAX_RECTS however many frames the stacks hold', () => {
    const many = buildTree(Array.from({ length: 5000 }, (_, i) => ({ path: ['root', `f${i}`], weight: 1000 })))
    const l = layoutFlame(many, [], 100_000)
    expect(l.rects.length).toBe(FLAME_MAX_RECTS)
    expect(l.folded).toBeGreaterThan(0)
  })

  it('survives a stack a hundred thousand frames deep', () => {
    const deep = buildTree([{ path: Array.from({ length: 100_000 }, (_, i) => `f${i}`), weight: 1 }])
    expect(deep.total).toBe(1)
    expect(layoutFlame(deep, [], 1000).rects.length).toBe(FLAME_MAX_RECTS)
  })

  it('reads stacks from a stack label or a folded name, and a span tree as self time', () => {
    expect(pathOf(' a; b;;c ')).toEqual(['a', 'b', 'c'])
    const s = stacksOf([
      { name: 'x', labels: { stack: 'a;b' }, weight: 3 },
      { name: 'p;q', labels: {}, weight: 2 },
      { name: 'plain', labels: {}, weight: 5 },
      { name: 'a;b', labels: {}, weight: null },
    ])
    expect(s).toEqual([{ path: ['a', 'b'], weight: 3 }, { path: ['p', 'q'], weight: 2 }])
    expect(hasStacks([{ name: 'plain' }])).toBe(false)
    expect(hasStacks([{ name: 'plain', labels: { stack: 'a' } }])).toBe(true)
    const spans = treeOfSpans([
      { id: '1', name: 'GET', duration: 10 },
      { id: '2', parent: '1', name: 'db', duration: 7 },
      { id: '3', parent: '9', name: 'orphan', duration: 1 },
    ])
    expect(nodeAt(spans, ['GET'])?.self).toBe(3)
    expect(nodeAt(spans, ['GET', 'db'])?.total).toBe(7)
    expect(nodeAt(spans, ['orphan'])?.total).toBe(1)
    expect(nameToken('db')).toBe(nameToken('db'))
    expect(nameToken('db')).toMatch(/^series-(10|[1-9])$/)
  })
})

describe('the flame graph panel', () => {
  const panel: Panel = { kind: 'flamegraph' }
  it('draws a rectangle a frame from series that name a stack, and a table of the same in the table view', () => {
    const frames = [frame('main;a', 3), frame('x', 1, { stack: 'main;b' })]
    const html = draw(panel, frames)
    expect(count(html, 'data-testid="flame-rect"')).toBe(4)
    expect(html).toContain('data-testid="flame-search"')
    expect(draw(panel, frames, true)).toContain('data-testid="flame-table"')
  })
  it('draws nothing but a quiet line when no series names a stack', () => {
    const html = draw(panel, [frame('plain', 5), frame('also', 2)])
    expect(html).toContain('data-testid="flame-none"')
    expect(html).not.toContain('flame-rect')
    expect(draw(panel, [])).toContain('data-testid="flame-none"')
  })
})

describe('canvas', () => {
  const root = (elements: unknown[]) => ({ root: { type: 'frame', elements } })
  const el = (type: string, extra: Record<string, unknown> = {}) => ({ type, name: type, placement: { left: 10, top: 20, width: 100, height: 40 }, ...extra })
  it('reads Grafana placements, texts and colours and leaves out a type it does not draw', () => {
    const c = readCanvas({ kind: 'canvas', options: root([
      el('rectangle', { background: { color: { fixed: '#ff0000' } }, config: { text: { fixed: 'Hello' } } }),
      el('metric-value', { config: { text: { mode: 'field', field: 'cpu' } } }),
      el('server'),
      { type: 'frame', elements: [el('ellipse')] },
    ]) })
    expect(c.elements.map((e) => e.type)).toEqual(['rectangle', 'metric-value', 'ellipse'])
    expect(c.elements[0].text).toBe('Hello')
    expect(c.elements[1].field).toBe('cpu')
    expect(c.left).toBe(1)
    expect([c.width, c.height]).toEqual([110, 60])
  })
  it('draws the elements and a series value, and says so when there is nothing to draw', () => {
    const p: Panel = { kind: 'canvas', options: root([el('rectangle', { config: { text: { fixed: 'Box' } } }), el('metric-value', { config: { text: { mode: 'field', field: 'cpu' } } })]) }
    const html = draw(p, [frame('cpu', 42)])
    expect(count(html, 'data-testid="canvas-element"')).toBe(2)
    expect(html).toContain('>Box<')
    expect(html).toContain('>42<')
    expect(draw({ kind: 'canvas' }, [])).toContain('data-testid="canvas-none"')
  })
  it('draws at most CANVAS_MAX elements and counts the rest', () => {
    const c = readCanvas({ kind: 'canvas', options: root(Array.from({ length: CANVAS_MAX + 5 }, () => el('rectangle'))) })
    expect(c.elements.length).toBe(CANVAS_MAX)
    expect(c.left).toBe(5)
  })
  it('puts no outside address in what it draws', () => {
    const p: Panel = { kind: 'canvas', options: root([el('rectangle', { config: { src: 'https://example.com/a.png' } })]) }
    expect(draw(p, [])).not.toMatch(/https?:|<image|<img/)
  })
})

describe('geomap', () => {
  const at = (name: string, v: number, lat: string, lon: string) => frame(name, v, { lat, lon })
  it('makes a marker of a series that names a place, and counts the others', () => {
    const g = geoPoints({ kind: 'geomap' }, [at('seoul', 5, '37.5', '127'), at('tokyo', 9, '35.7', '139.7'), frame('nowhere', 1), at('bad', 1, '95', '0')])
    expect(g.points.map((p) => p.name)).toEqual(['seoul', 'tokyo'])
    expect(g.noPlace).toBe(2)
    expect(g.points[1].radius).toBeGreaterThan(g.points[0].radius)
  })
  it('reads the label names the layer gives, as Grafana writes them', () => {
    const p: Panel = { kind: 'geomap', options: { layers: [{ type: 'markers', location: { mode: 'coords', latitude: 'y', longitude: 'x' } }] } }
    expect(geoPoints(p, [frame('a', 1, { y: '10', x: '20' })]).points).toHaveLength(1)
  })
  it('draws at most GEO_MAX markers', () => {
    const many = Array.from({ length: GEO_MAX + 7 }, (_, i) => at(`s${i}`, i, '10', '10'))
    const g = geoPoints({ kind: 'geomap' }, many)
    expect(g.points.length).toBe(GEO_MAX)
    expect(g.left).toBe(7)
  })
  it('projects the world onto 1000 by 500 with the view centre in the middle, and zoom narrows the span', () => {
    const w = viewOf({ kind: 'geomap' })
    expect(project(w, 0, 0)).toEqual({ x: 500, y: 250 })
    expect(project(w, 90, -180)).toEqual({ x: 0, y: 0 })
    const z = viewOf({ kind: 'geomap', options: { view: { id: 'coords', lat: 37, lon: 127, zoom: 3 } } })
    expect(z.span).toBe(90)
    expect(project(z, 37, 127)).toEqual({ x: 500, y: 250 })
  })
  it('ships a land outline inside the console that makes a path, and draws markers at once with no outside address', () => {
    expect(WORLD_LAND.length).toBeGreaterThan(50)
    expect(landPath(WORLD_LAND, viewOf({ kind: 'geomap' })).startsWith('M')).toBe(true)
    const html = draw({ kind: 'geomap' }, [at('seoul', 5, '37.5', '127')])
    expect(count(html, 'data-testid="geomap-marker"')).toBe(1)
    expect(html).not.toMatch(/https?:|<image|<img/)
    expect(draw({ kind: 'geomap' }, [frame('plain', 1)])).toContain('data-testid="geomap-none"')
  })
})

describe('suggestions', () => {
  it('offers a flame graph for series that name stacks and a geomap for series that name places, first', () => {
    expect(suggestKinds(shapeOfFrames([frame('a;b', 1), frame('a;c', 2)]))[0].kind).toBe('flamegraph')
    expect(suggestKinds(shapeOfFrames([frame('s1', 1, { lat: '1', lon: '2' }), frame('s2', 1, { latitude: '1', lng: '2' })]))[0].kind).toBe('geomap')
    const plain = suggestKinds(shapeOfFrames([frame('a', 1), frame('b', 2)])).map((s) => s.kind)
    expect(plain).not.toContain('flamegraph')
    expect(plain).not.toContain('geomap')
  })
  it('does not offer them from one series that lacks the labels, and the editor can draw both', () => {
    const r: PanelResult = { frames: [frame('a;b', 1)], moreSeries: 0, logs: [], logsTruncated: false }
    expect(suggestionsFor(r)[0].kind).toBe('flamegraph')
    expect(suggestionsFor({ ...r, frames: [frame('x', 1, { lat: '1' })] }).map((s) => s.kind)).not.toContain('geomap')
  })
})
