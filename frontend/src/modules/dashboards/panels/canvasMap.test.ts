import { createElement } from 'react'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import type { Panel } from '../model'
import type { Frame } from '../queries'
import { addDashboardsStrings } from '../strings'
import { LineGeometry, type LonLat } from '../transforms/geometry'
import { indexRows } from '../transforms/places'
import { PANEL_BODIES } from './bodies'
import { linkEnds, readCanvas, zoomCanvas, CANVAS_ZOOM_MAX } from './canvas'
import type { PanelResult } from './common'
import { asDots, geoLayers, geoLegend, layersLeft, viewOf, viewPlace, GEO_LAYERS_MAX, GEO_LINE_MAX, GEO_MAX } from './geomap/geomap'

// What the canvas and the map read since 0.9.3 (options of an imported panel): every drawing here is of made-up data.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const frame = (name: string, v: number, labels: Record<string, string> = {}, refId = 'A'): Frame => ({ refId, name, labels, times: [1], values: [v] })
const draw = (panel: Panel, frames: Frame[] = []) => {
  const result: PanelResult = { frames, moreSeries: 0, logs: [], logsTruncated: false }
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(PANEL_BODIES[panel.kind], { panel, title: '', result, fromMs: 0, toMs: 1000 })))
}
const el = (name: string, extra: Record<string, unknown> = {}) => ({ type: 'rectangle', name, placement: { left: 10, top: 20, width: 100, height: 40 }, ...extra })
const canvas = (elements: unknown[], options: Record<string, unknown> = {}): Panel => ({ kind: 'canvas', options: { root: { elements }, ...options } })

describe('canvas elements with a constraint', () => {
  it('stand at their top and left: the constraint is not read', () => {
    const out = draw(canvas([el('a', { constraint: { horizontal: 'right', vertical: 'bottom' } })]))
    expect(out).toContain('viewBox="0 0 110 60"')
    expect(out).toContain('<rect x="10" y="20"')
  })
})

describe('canvas connections', () => {
  const a = el('a', { connections: [{ targetName: 'b', direction: 'reverse', source: { x: 1, y: 1 }, target: { x: -1, y: -1 }, color: { fixed: 'red' }, size: { fixed: 3 } }] })
  const b = el('b', { placement: { left: 210, top: 20, width: 100, height: 40 } })

  it('joins the two centres with no head, whatever anchors and direction are written', () => {
    const read = readCanvas(canvas([a, b]))
    expect(linkEnds(read.links[0], read.elements)).toEqual({ x1: 60, y1: 40, x2: 260, y2: 40 })
    expect(read.links[0]).toMatchObject({ width: 3, color: 'red' })
    const out = draw(canvas([a, b]))
    expect(out).toContain('data-testid="canvas-link"')
    expect(out).not.toContain('<polygon')
    expect(out).not.toContain('canvas-links-left')
  })

  it('is drawn under the elements, so their words stand on the line', () => {
    const out = draw(canvas([a, b]))
    expect(out.indexOf('data-testid="canvas-link"')).toBeGreaterThan(-1)
    expect(out.indexOf('data-testid="canvas-link"')).toBeLessThan(out.indexOf('data-testid="canvas-element"'))
  })

  it('is drawn over an element that lies behind both of its ends', () => {
    const out = draw(canvas([el('back', { placement: { left: 0, top: 0, width: 600, height: 300 } }), a, b]))
    const elements = [...out.matchAll(/data-testid="canvas-element"/g)].map((m) => m.index)
    const link = out.indexOf('data-testid="canvas-link"')
    expect(link).toBeGreaterThan(elements[0])
    expect(link).toBeLessThan(elements[1])
  })

  it('leaves out one with an end that is not drawn, at either end, and counts it', () => {
    const to = readCanvas(canvas([a, { ...b, type: 'server' }]))
    expect([to.links.length, to.linksLeft]).toEqual([0, 1])
    for (const type of ['icon', 'frame']) {
      const from = readCanvas(canvas([{ ...a, type }, b]))
      expect([from.links.length, from.linksLeft]).toEqual([0, 1])
    }
    expect(draw(canvas([a]))).toContain('canvas-links-left')
  })
})

describe('canvas looks', () => {
  it('colours by a series\' value where a field is named, over the fixed colour', () => {
    const panel: Panel = { ...canvas([el('a', { background: { color: { field: 'cpu', fixed: 'blue' } } })]), fieldDefaults: { thresholds: { mode: 'absolute', steps: [{ color: 'state-ok', value: null }, { color: 'state-crit', value: 50 }] } } }
    expect(draw(panel, [frame('cpu', 90)])).toContain('fill="var(--color-state-crit)"')
    expect(draw(panel, [frame('cpu', 10)])).toContain('fill="var(--color-state-ok)"')
  })

  it('reads percentage steps against Min and Max, and where one is not written against all the series', () => {
    const steps = { mode: 'percentage' as const, steps: [{ color: 'state-ok', value: null }, { color: 'state-crit', value: 50 }] }
    const drawn = (range: Panel['fieldDefaults'], value: number, others: number[]) => {
      const panel: Panel = { ...canvas([el('a', { background: { color: { field: 'cpu', fixed: 'blue' } } })]), fieldDefaults: { thresholds: steps, ...range } }
      return draw(panel, [frame('cpu', value), ...others.map((v, i) => frame(`other${i}`, v))])
    }
    const ok = 'fill="var(--color-state-ok)"'
    const crit = 'fill="var(--color-state-crit)"'
    // neither written, or both null: 0 to 200 are the smallest and largest of the series
    for (const range of [{}, { min: null, max: null }]) {
      expect(drawn(range, 60, [0, 200])).toContain(ok)
      expect(drawn(range, 150, [0, 200])).toContain(crit)
    }
    // one written: the other still comes from the series
    expect(drawn({ min: 100 }, 140, [0, 200])).toContain(ok)
    expect(drawn({ min: 100, max: null }, 160, [0, 200])).toContain(crit)
    expect(drawn({ max: 1000 }, 60, [0])).toContain(ok)
    expect(drawn({ min: null, max: 100 }, 60, [0])).toContain(crit)
    // one value alone, or all equal, spans from 0 to it, so the smallest is never the largest
    expect(drawn({}, 10, [])).toContain(crit)
    expect(drawn({}, 30, [30])).toContain(crit)
    expect(drawn({}, 0, [])).toContain(ok)
    expect(drawn({}, -5, [])).toContain(ok)
  })

  it('takes no step colour where no series has a value', () => {
    const panel: Panel = { ...canvas([el('a', { background: { color: { field: 'cpu', fixed: 'blue' } } })]), fieldDefaults: { thresholds: { mode: 'percentage', steps: [{ color: 'state-ok', value: null }, { color: 'state-crit', value: 50 }] } } }
    const out = draw(panel, [{ ...frame('cpu', 0), values: [null] }])
    expect(out).toContain('canvas-panel')
    expect(out).not.toMatch(/fill="var\(--color-state-(ok|crit)\)"/)
  })

  it('writes the size, alignment, round corners and turn, and none where none is written', () => {
    const out = draw(canvas([el('a', { config: { text: { fixed: 'T' }, size: 24, align: 'left', valign: 'top' }, border: { radius: 8 }, placement: { left: 0, top: 0, width: 100, height: 100, rotation: 90 } })]))
    for (const part of ['font-size="24"', 'text-anchor="start"', 'y="14"', 'rx="8"', 'rotate(90 50 50)']) expect(out).toContain(part)
    const plain = draw(canvas([el('a', { config: { text: { fixed: 'T' } } })]))
    expect(plain).toContain('text-anchor="middle"')
    expect(plain).not.toMatch(/rx=|rotate\(/)
  })

  it('has zoom buttons only where the panel asks, and holds the zoom between 1 and the most', () => {
    expect(draw(canvas([el('a')]))).not.toContain('canvas-zoom-in')
    expect(draw(canvas([el('a')], { panZoom: true }))).toContain('canvas-zoom-in')
    let view = { zoom: 1, x: 0, y: 0 }
    for (let i = 0; i < 20; i++) view = zoomCanvas(view, 'in', 100, 100)
    expect(view.zoom).toBe(CANVAS_ZOOM_MAX)
    for (let i = 0; i < 20; i++) view = zoomCanvas(view, 'out', 100, 100)
    expect(view).toEqual({ zoom: 1, x: 0, y: 0 })
  })
})

const map = (options: Record<string, unknown>): Panel => ({ kind: 'geomap', options })
const here = (name: string, v: number, lat: string, lon: string, refId = 'A') => frame(name, v, { lat, lon }, refId)

describe('map layers', () => {
  it('draws every marker layer, each its own query where it names one, and names the others', () => {
    const panel = map({ layers: [
      { type: 'markers', filterData: { id: 'byRefId', options: 'A' }, config: { style: { color: { fixed: 'red' } } } },
      { type: 'markers', filterData: { id: 'byRefId', options: 'B' }, config: { style: { color: { fixed: 'green' } } } },
      { type: 'heatmap', name: 'Heat' },
    ] })
    const got = geoLayers(panel, [here('a', 1, '1', '1', 'A'), here('b', 2, '2', '2', 'B')])
    expect(got.points.map((p) => [p.name, p.index])).toEqual([['a', 0], ['b', 1]])
    expect(got.points[0].token).not.toBe(got.points[1].token)
    expect(layersLeft(panel)).toEqual(['Heat'])
    expect(layersLeft(map({ layers: [{ type: 'markers' }] }))).toEqual([])
  })

  it('keeps all marker layers to the marker limit together', () => {
    const many = Array.from({ length: GEO_MAX }, (_, i) => here(`s${i}`, i, '1', '1'))
    const got = geoLayers(map({ layers: [{ type: 'markers' }, { type: 'markers' }] }), many)
    expect([got.points.length, got.left]).toEqual([GEO_MAX, GEO_MAX])
  })

  it('reads a fixed colour, opacity and label, and leaves the colour to the field where one is named', () => {
    const style = (extra: Record<string, unknown>) => map({ layers: [{ type: 'markers', config: { style: extra } }] })
    const got = geoLayers(style({ color: { fixed: 'red' }, opacity: 0.3, text: { mode: 'field', field: 'city' } }), [frame('a', 1, { lat: '1', lon: '1', city: 'Alpha' })])
    expect(got.points[0]).toMatchObject({ opacity: 0.3, label: 'Alpha' })
    expect(got.points[0].token).not.toBe('series-1')
    expect(geoLayers(style({ color: { fixed: 'red', field: 'Value' } }), [here('a', 1, '1', '1')]).points[0].token).toBe('series-1')
  })

  it('says when an icon or a turn is drawn as a dot', () => {
    const style = (extra: Record<string, unknown>) => map({ layers: [{ type: 'markers', config: { style: extra } }] })
    expect(asDots(style({ symbol: { fixed: 'img/icons/marker/plane.svg' } }))).toBe(true)
    expect(asDots(style({ rotation: { fixed: 45 } }))).toBe(true)
    expect(asDots(style({ symbol: { fixed: 'img/icons/marker/circle.svg' }, rotation: { fixed: 0 } }))).toBe(false)
  })
})

describe('several marker layers', () => {
  const layers = (n: number, extra: (i: number) => Record<string, unknown> = () => ({})) => map({ layers: Array.from({ length: n }, (_, i) => ({ type: 'markers', name: `L${i}`, ...extra(i) })) })
  const held = (ref: string) => ({ filterData: { id: 'byRefId', options: ref } })

  it('adds up the rows left out over the queries read, and counts them once where the rows are the same', () => {
    const frames = [frame('a', 1, {}, 'A'), here('b', 2, '2', '2', 'B')]
    expect(geoLayers(layers(2, (i) => held(i ? 'B' : 'A')), frames).noPlace).toBe(1)
    expect(geoLayers(layers(2, () => held('A')), frames).noPlace).toBe(1)
    expect(geoLayers(layers(2), frames).noPlace).toBe(1)
  })

  it('counts the rows left out where a layer of every query stands beside one held to a query', () => {
    const frames = [frame('a', 1, {}, 'A'), here('b', 2, '2', '2', 'B')]
    expect(geoLayers(layers(2, (i) => (i ? held('B') : {})), frames).noPlace).toBe(1)
    expect(geoLayers(layers(3, (i) => (i === 2 ? held('A') : {})), frames).noPlace).toBe(1)
  })

  it('draws no more marker layers than the limit, names the rest and keeps the lines of all to the line limit', () => {
    const panel = layers(GEO_LAYERS_MAX + 2)
    expect(geoLayers(panel, [here('a', 1, '1', '1')]).points).toHaveLength(GEO_LAYERS_MAX)
    expect(layersLeft(panel)).toEqual([`L${GEO_LAYERS_MAX}`, `L${GEO_LAYERS_MAX + 1}`])
    const coords = Array.from({ length: GEO_LINE_MAX - 1 }, (_, i): LonLat => [i % 100, 1])
    const tables = [{ fields: [{ name: 'Line', type: 'other' as const, geo: true as const, values: [new LineGeometry(coords)] }] }]
    const got = geoLayers(map({ layers: [{ type: 'markers' }, { type: 'markers' }] }), [], tables)
    expect([got.lines.length, got.lines[0].coords.length, got.linesCut]).toEqual([1, GEO_LINE_MAX - 1, GEO_LINE_MAX - 1])
  })

  it('keeps a fixed colour apart from the thresholds in the legend', () => {
    const panel: Panel = { ...map({ layers: [{ type: 'markers', config: { style: { color: { fixed: 'red' } } } }] }), fieldDefaults: { thresholds: { mode: 'absolute', steps: [{ color: 'state-ok', value: null }, { color: 'state-crit', value: 80 }] } } }
    const got = geoLegend(panel, geoLayers(panel, [here('a', 5, '1', '1')]).points)
    expect(got).toMatchObject([{ fixed: true, from: null, count: 1 }])
  })

  it('writes the value label as the value is shown, with its unit', () => {
    const panel: Panel = { ...map({ layers: [{ type: 'markers', config: { style: { text: { mode: 'field', field: 'Value' } } } }] }), fieldDefaults: { unit: 'percent', decimals: 1 } }
    expect(geoLayers(panel, [here('a', 0.12345678901, '1', '1')]).points[0].label).toBe('0.1%')
  })
})

describe('the view and controls of a map', () => {
  it('fits the points, centres on a country it knows, and else shows the world', () => {
    const fit = viewOf(map({ view: { id: 'fit' } }), [{ lat: 10, lon: 20 }, { lat: 30, lon: 60 }])
    expect(fit).toEqual({ lat: 20, lon: 40, span: 48 })
    expect(viewOf(map({ view: { id: 'fit' } }), [{ lat: 1, lon: 1 }]).span).toBe(10)
    const places = () => indexRows(['XA|XAA|Testland|5|6'], true)
    expect(viewOf(map({ view: { id: 'testland', zoom: 3 } }), [], places)).toEqual({ lat: 5, lon: 6, span: 90 })
    expect(viewOf(map({ view: { id: 'europe' } }), [], places)).toEqual({ lat: 0, lon: 0, span: 360 })
    expect([viewPlace(map({ view: { id: 'zero' } })), viewPlace(map({ view: { id: 'testland' } }))]).toEqual(['', 'testland'])
  })

  it('hides the zoom buttons, the scale and the marker titles only when told to', () => {
    const frames = [here('a', 1, '1', '1')]
    const plain = draw(map({}), frames)
    for (const id of ['geomap-zoom-in', 'geomap-scale', '<title>a']) expect(plain).toContain(id)
    const off = draw(map({ controls: { showZoom: false, showScale: false }, tooltip: { mode: 'none' }, layers: [{ type: 'geojson' }] }), frames)
    for (const id of ['geomap-zoom-in', 'geomap-scale', '<title>a']) expect(off).not.toContain(id)
    expect(off).toContain('Layers not drawn: geojson')
    expect(off).not.toMatch(/https?:|<image|<img/)
  })
})
