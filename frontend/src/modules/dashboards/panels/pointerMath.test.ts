import { describe, expect, it } from 'vitest'

import { dragScroll, startsDrag, tipPlace, TIP_OFFSET, wheelZoomDir } from './pointerMath'
import { relatedTo, serviceMapAddress, layoutOf } from './nodeGraph'
import { dragView, unitsPerPixel, wheelView, WIDTH, GEO_SPAN_MIN } from './geomap/geomap'
import { hasTip } from './canvas'
import type { CallEdge, CallsAnswer } from './consoleReads'

// The arithmetic of the wheel, the drag, the tooltip place and the neighbour light of the node graph, the geomap and the canvas.

describe('wheel', () => {
  it('zooms only with Ctrl or Cmd held, in for a turn away and out for a turn toward', () => {
    expect(wheelZoomDir({ ctrlKey: false, metaKey: false, deltaY: -100 })).toBeNull()
    expect(wheelZoomDir({ ctrlKey: true, metaKey: false, deltaY: -1 })).toBe('in')
    expect(wheelZoomDir({ ctrlKey: false, metaKey: true, deltaY: 1 })).toBe('out')
    expect(wheelZoomDir({ ctrlKey: true, metaKey: false, deltaY: 0 })).toBe('out')
  })
  it('leaves the geomap view as it is for a plain wheel and zooms it for Ctrl', () => {
    const v = { lat: 5, lon: 6, span: 100 }
    expect(wheelView(v, { ctrlKey: false, metaKey: false, deltaY: -5 })).toBe(v)
    expect(wheelView(v, { ctrlKey: true, metaKey: false, deltaY: -5 }).span).toBeLessThan(100)
    expect(wheelView(v, { ctrlKey: true, metaKey: false, deltaY: 5 }).span).toBeGreaterThan(100)
    expect(wheelView({ ...v, span: GEO_SPAN_MIN }, { ctrlKey: true, metaKey: false, deltaY: -5 }).span).toBe(GEO_SPAN_MIN)
  })
})

describe('drag', () => {
  it('starts on the main button over an empty place only', () => {
    expect(startsDrag({ button: 0 }, false)).toBe(true)
    expect(startsDrag({ button: 0 }, true)).toBe(false)
    expect(startsDrag({ button: 1 }, false)).toBe(false)
    expect(startsDrag({ button: 2 }, false)).toBe(false)
  })
  it('moves the scroll against the pointer', () => {
    const start = { x: 100, y: 100, left: 50, top: 20 }
    expect(dragScroll(start, { x: 100, y: 100 })).toEqual({ left: 50, top: 20 })
    expect(dragScroll(start, { x: 130, y: 90 })).toEqual({ left: 20, top: 30 })
  })
  it('moves the geomap by the pointer in drawing units, fitted to the narrower side of its box', () => {
    expect(unitsPerPixel({ width: 500, height: 400 })).toBe(WIDTH / 500)
    expect(unitsPerPixel({ width: 2000, height: 250 })).toBe(WIDTH / 500)
    expect(unitsPerPixel({ width: 0, height: 0 })).toBe(WIDTH)
    const start = { x: 10, y: 10, view: { lat: 0, lon: 0, span: 100 } }
    const to = dragView(start, { x: 10 + 100, y: 10 }, { width: 1000, height: 500 })
    expect(to.lon).toBeCloseTo(-10)
    expect(to.lat).toBeCloseTo(0)
    expect(dragView(start, { x: 10, y: 10 }, { width: 1000, height: 500 })).toEqual(start.view)
  })
})

describe('tooltip place', () => {
  it('is a little below and right of the pointer, from the frame when it is measured', () => {
    expect(tipPlace({ clientX: 30, clientY: 40 })).toEqual({ left: 42, top: 52 })
    expect(tipPlace({ clientX: 30, clientY: 40 }, { left: 10, top: 25 })).toEqual({ left: 32, top: 27 })
    expect(TIP_OFFSET).toBe(12)
  })
  it('is shown for a canvas element with a menu or a series', () => {
    expect(hasTip(true, { field: '' })).toBe(true)
    expect(hasTip(false, { field: 'cpu' })).toBe(true)
    expect(hasTip(false, { field: '' })).toBe(false)
    expect(hasTip(undefined, { field: '' })).toBe(false)
  })
})

describe('node graph: what is lit, the keys of the lines, the link', () => {
  const end = (name: string) => ({ id: `n/Deployment/${name}`, namespace: 'n', kind: 'Deployment', name })
  const edge = (a: string, b: string, extra: Partial<CallEdge> = {}): CallEdge => ({ from: end(a), to: end(b), sources: ['traces'], requests: 10, errors: 0, error_ratio: 0, ...extra })
  const answer = (edges: CallEdge[]): CallsAnswer => ({ available: true, sources: [], paths: [], suspects: [], edges, edges_total: edges.length })
  const calls = answer([edge('web', 'api'), edge('api', 'db'), edge('x', 'y')])
  const g = layoutOf(calls, { errorsOnly: false })
  const id = (n: string) => `n/Deployment/${n}`
  const key = (a: string, b: string) => (g.edges.find((e) => e.from === id(a) && e.to === id(b)) as (typeof g.edges)[number]).key

  it('lights everything while nothing is held', () => {
    expect(relatedTo(g, null, 'node', id('x'))).toBe(true)
    expect(relatedTo(g, null, 'edge', key('x', 'y'))).toBe(true)
  })
  it('lights a held box, its neighbours and its lines only', () => {
    const held = { kind: 'node', id: id('api') } as const
    expect(['web', 'api', 'db', 'x', 'y'].map((n) => relatedTo(g, held, 'node', id(n)))).toEqual([true, true, true, false, false])
    expect(relatedTo(g, held, 'edge', key('web', 'api'))).toBe(true)
    expect(relatedTo(g, held, 'edge', key('x', 'y'))).toBe(false)
  })
  it('lights a held line and its two ends only', () => {
    const held = { kind: 'edge', key: key('x', 'y') } as const
    expect(['web', 'x', 'y'].map((n) => relatedTo(g, held, 'node', id(n)))).toEqual([false, true, true])
    expect(relatedTo(g, held, 'edge', key('x', 'y'))).toBe(true)
    expect(relatedTo(g, held, 'edge', key('web', 'api'))).toBe(false)
    expect(relatedTo(g, { kind: 'edge', key: 'gone' }, 'node', id('x'))).toBe(false)
  })
  it('names a line by its ends, so another order of the calls gives the same keys', () => {
    const again = layoutOf(answer([...calls.edges].reverse()), { errorsOnly: false })
    for (const e of g.edges) expect(again.edges.find((o) => o.from === e.from && o.to === e.to)?.key).toBe(e.key)
    expect(new Set(g.edges.map((e) => e.key)).size).toBe(g.edges.length)
  })
  it('keeps two calls between the same ends apart', () => {
    const twice = layoutOf(answer([edge('a', 'b', { sources: ['traces'] }), edge('a', 'b', { sources: ['hubble'] }), edge('a', 'b', { sources: ['hubble'] })]), { errorsOnly: false })
    expect(new Set(twice.edges.map((e) => e.key)).size).toBe(3)
  })
  it('puts the cluster in the service map link when it has one', () => {
    expect(serviceMapAddress('n&x')).toBe('/service-map?namespace=n%26x')
    expect(serviceMapAddress('n', 'east 1')).toBe('/service-map?namespace=n&cluster=east%201')
  })
})
