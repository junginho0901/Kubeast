import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// What the pointer does on three panels drawn as SVG, run in react-dom with a few DOM parts (fakeDom.ts) and the listeners a panel
// puts on an element kept so a test can send the wheel: the node graph (Ctrl or Cmd with the wheel zooms, a press on an empty place
// and a drag moves the picture), the geomap (the same, on its view) and the canvas element's tooltip (its name, its value and
// where its data links lead, placed beside the pointer, gone when the pointer leaves).

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())
vi.mock('uplot', () => ({ default: { sync: () => ({ sub() {}, unsub() {}, pub() {}, plots: [] }) } }))
// the data links a canvas element lists, which a dashboard's environment would give
vi.mock('./chartMenus', async (original) => {
  const m = await original<typeof import('./chartMenus')>()
  return {
    ...m,
    frameItems: () => ({
      chips: [],
      links: [
        { title: 'Docs', target: { kind: 'external', href: 'https://docs.example.com/a/b?token=1' } },
        { title: 'Pod', target: { kind: 'console', path: '/pods/web?secret=1', cluster: 'c' } },
      ],
    }),
  }
})

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import type { PanelResult } from './common'
import type { CallEdge, CallsAnswer } from './consoleReads'
import { layoutOf } from './nodeGraph'
import { TIP_OFFSET } from './pointerMath'
import { byTestId, FakeNode, propsOf } from './fakeDom'
import { GraphDrawing } from './NodeGraphPanel'
import GeomapPanel from './GeomapPanel'
import CanvasPanel from './CanvasPanel'

type Handler = (e: unknown) => void
const proto = FakeNode.prototype as unknown as Record<string, unknown>
proto.addEventListener = function (this: FakeNode, kind: string, fn: Handler) { ((this['listeners'] ??= {}) as Record<string, Handler[]>)[kind] = [...(((this['listeners'] ?? {}) as Record<string, Handler[]>)[kind] ?? []), fn] }
proto.removeEventListener = function (this: FakeNode, kind: string, fn: Handler) { const l = (this['listeners'] ?? {}) as Record<string, Handler[]>; l[kind] = (l[kind] ?? []).filter((f) => f !== fn) }
proto.getBoundingClientRect = function () { return { left: 10, top: 20, width: 400, height: 200 } }
const wheelOn = (node: FakeNode): Handler[] => ((node['listeners'] ?? {}) as Record<string, Handler[]>)['wheel'] ?? []

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

let root: Root | null = null
let container: FakeNode
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
})
async function render(node: unknown) {
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  await act(async () => { root!.render(createElement(I18nextProvider, { i18n }, node as never)) })
}
const wheel = (ctrlKey: boolean, deltaY: number) => ({ ctrlKey, metaKey: false, deltaY, preventDefault: vi.fn() })
const onEmpty = { closest: () => null }
const onItem = { closest: () => ({}) }

const end = (name: string) => ({ id: `a/Deployment/${name}`, namespace: 'a', kind: 'Deployment', name })
const edge = (from: string, to: string): CallEdge => ({ from: end(from), to: end(to), sources: ['traces'], requests: 100, errors: 0, error_ratio: 0 })
const calls: CallsAnswer = { available: true, sources: [], paths: [], suspects: [], edges: [edge('web', 'api')], edges_total: 1 }

describe('the node graph', () => {
  const scale = () => Number(byTestId(container, 'nodegraph-svg')?.attributes['data-scale'])
  const scroller = () => byTestId(container, 'nodegraph-scroller') as FakeNode
  const draw = () => render(createElement(GraphDrawing, { layout: layoutOf(calls, { errorsOnly: false }), calls }))

  it('zooms in and out with Ctrl or Cmd and the wheel, and leaves a plain wheel to scroll the page', async () => {
    await draw()
    expect(scale()).toBe(1)
    const plain = wheel(false, -100)
    await act(async () => { wheelOn(scroller())[0](plain) })
    expect(scale()).toBe(1)
    expect(plain.preventDefault).not.toHaveBeenCalled()
    const zoomIn = wheel(true, -100)
    await act(async () => { wheelOn(scroller())[0](zoomIn) })
    expect(scale()).toBe(1.5)
    expect(zoomIn.preventDefault).toHaveBeenCalled()
    await act(async () => { wheelOn(scroller())[0](wheel(true, 100)) })
    expect(scale()).toBe(1)
  })

  it('moves the picture with a drag from an empty place, and not from a box', async () => {
    await draw()
    const el = scroller()
    el['scrollLeft'] = 50
    el['scrollTop'] = 30
    await act(async () => { propsOf(el)['onPointerDown']({ button: 0, clientX: 100, clientY: 100, target: onItem }) })
    await act(async () => { propsOf(el)['onPointerMove']({ clientX: 80, clientY: 90 }) })
    expect([el['scrollLeft'], el['scrollTop']]).toEqual([50, 30])
    await act(async () => { propsOf(el)['onPointerDown']({ button: 0, clientX: 100, clientY: 100, target: onEmpty }) })
    await act(async () => { propsOf(el)['onPointerMove']({ clientX: 80, clientY: 90 }) })
    expect([el['scrollLeft'], el['scrollTop']]).toEqual([70, 40])
    await act(async () => { propsOf(el)['onPointerUp']() })
    await act(async () => { propsOf(el)['onPointerMove']({ clientX: 0, clientY: 0 }) })
    expect([el['scrollLeft'], el['scrollTop']]).toEqual([70, 40])
  })
})

describe('the geomap', () => {
  const result = { frames: [{ refId: 'A', name: 'seoul', labels: { lat: '37.5', lon: '127' }, times: [1], values: [5] }], moreSeries: 0, logs: [], logsTruncated: false } as unknown as PanelResult
  const draw = () => render(createElement(GeomapPanel, { panel: { kind: 'geomap', queries: [] } as unknown as Panel, title: 'g', result, fromMs: 0, toMs: 1000 } as never))
  const box = () => byTestId(container, 'geomap-box') as FakeNode
  const moved = () => byTestId(container, 'geomap-reset')?.attributes['disabled'] === undefined
  // the marker is off the view's centre (the world's), so it moves out from it as the view closes in
  const km = () => byTestId(container, 'geomap-marker')?.attributes['cx']

  it('zooms with Ctrl or Cmd and the wheel, and a plain wheel moves nothing', async () => {
    await draw()
    expect(moved()).toBe(false)
    const first = km()
    const plain = wheel(false, -100)
    await act(async () => { wheelOn(box())[0](plain) })
    expect(moved()).toBe(false)
    expect(plain.preventDefault).not.toHaveBeenCalled()
    const zoomIn = wheel(true, -100)
    await act(async () => { wheelOn(box())[0](zoomIn) })
    expect(moved()).toBe(true)
    expect(zoomIn.preventDefault).toHaveBeenCalled()
    expect(km()).not.toBe(first)
  })

  it('moves the view with a drag from an empty place, which Reset view takes back, and a press on a marker moves nothing', async () => {
    await draw()
    const first = km()
    await act(async () => { propsOf(box())['onPointerDown']({ button: 0, clientX: 100, clientY: 100, target: onItem }) })
    await act(async () => { propsOf(box())['onPointerMove']({ clientX: 140, clientY: 120 }) })
    expect(moved()).toBe(false)
    await act(async () => { propsOf(box())['onPointerDown']({ button: 0, clientX: 100, clientY: 100, target: onEmpty }) })
    await act(async () => { propsOf(box())['onPointerMove']({ clientX: 140, clientY: 120 }) })
    expect(moved()).toBe(true)
    // the picture follows the pointer: the marker has moved right by the drag, in the drawing's units
    expect(Number(km())).toBeGreaterThan(Number(first))
    await act(async () => { propsOf(box())['onPointerUp']() })
    await act(async () => { propsOf(byTestId(container, 'geomap-reset') as FakeNode)['onClick']() })
    expect(moved()).toBe(false)
  })
})

describe('the canvas element tooltip', () => {
  const result = { frames: [{ refId: 'A', name: 'cpu', labels: {}, times: [1], values: [42] }], moreSeries: 0, logs: [], logsTruncated: false } as unknown as PanelResult
  const element = (name: string, field: string, left: number) => ({ type: 'metric-value', name, placement: { left, top: 0, width: 100, height: 50 }, config: { text: { field } }, background: {}, border: {} })
  const draw = () => render(createElement(CanvasPanel, {
    panel: { kind: 'canvas', queries: [], options: { root: { elements: [element('CPU box', 'cpu', 0), { type: 'rectangle', name: 'plain', placement: { left: 100, top: 0, width: 100, height: 50 }, background: {}, border: {} }] } } } as unknown as Panel,
    title: 'c', result, fromMs: 0, toMs: 1000,
  } as never))
  const elements = () => {
    const walkAll = (n: FakeNode): FakeNode[] => [n, ...n.childNodes.flatMap(walkAll)]
    return walkAll(container).filter((n) => n.attributes['data-testid'] === 'canvas-element')
  }

  it('shows the name, the value and where each data link leads under the pointer, and no query of a link', async () => {
    await draw()
    expect(byTestId(container, 'canvas-tip')).toBeUndefined()
    await act(async () => { propsOf(elements()[0])['onPointerMove']({ clientX: 60, clientY: 90 }) })
    const tip = byTestId(container, 'canvas-tip') as FakeNode
    expect(tip.textContent).toContain('CPU box')
    expect(tip.textContent).toContain('42')
    expect(tip.textContent).toContain('Docs → docs.example.com')
    expect(tip.textContent).toContain('Pod → /pods/web')
    expect(tip.textContent).not.toContain('token')
    expect(tip.textContent).not.toContain('secret')
    // a little below and right of the pointer, measured from the frame's top left
    expect(tip.style['left']).toBe(`${60 - 10 + TIP_OFFSET}px`)
    expect(tip.style['top']).toBe(`${90 - 20 + TIP_OFFSET}px`)
  })

  it('has no tooltip on an element that reads no series, and drops it when the pointer leaves the element', async () => {
    await draw()
    expect(propsOf(elements()[1])['onPointerMove']).toBeUndefined()
    await act(async () => { propsOf(elements()[0])['onPointerMove']({ clientX: 60, clientY: 90 }) })
    expect(byTestId(container, 'canvas-tip')).toBeDefined()
    await act(async () => { propsOf(elements()[0])['onPointerLeave']() })
    expect(byTestId(container, 'canvas-tip')).toBeUndefined()
  })

  it('drops the tooltip when the pointer leaves the panel', async () => {
    await draw()
    await act(async () => { propsOf(elements()[0])['onPointerMove']({ clientX: 60, clientY: 90 }) })
    const frame = (byTestId(container, 'canvas-tip') as FakeNode).parentNode as FakeNode
    await act(async () => { propsOf(frame)['onPointerLeave']() })
    expect(byTestId(container, 'canvas-tip')).toBeUndefined()
  })
})
