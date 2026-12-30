// The canvas on a stand-in scene: the size callback the browser may call after the box is gone, and the names written over it.
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
const drawn = vi.hoisted(() => ({ frame: () => {}, names: null as null | Record<string, string>, asked: 0 }))
vi.mock('@/pages/infra-map/scene', () => ({
  createScene: (_: unknown, options: { onFrame: () => void }) => {
    drawn.frame = options.onFrame
    return { setData: () => {}, setSize: () => {}, view: () => {}, project: () => null, dispose: () => {} }
  },
}))
vi.mock('@/pages/infra-map/labels', () => ({
  labelsOf: (_p: unknown, _d: unknown, names: Record<string, string>) => { drawn.names = names; drawn.asked++; return { labels: [], hard: [], soft: [] } },
  NARROW: 500,
  placeLabels: () => [],
  measureWith: () => undefined,
}))

import { mount } from '@/testing/renderTest'
import { act, createElement } from 'react'
import InfraMapCanvas from './InfraMapCanvas'

const props = { selected: null, label: 'map', strict: true, onShown: () => {}, onSelect: () => {}, onUnavailable: () => {}, onLost: () => {} }
const real = globalThis.ResizeObserver
afterEach(() => { globalThis.ResizeObserver = real; vi.restoreAllMocks() })

// what the fake DOM of the tests has not: a canvas's dataset and append
function fakeCanvas() {
  const make = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation(((name: string) => {
    const node = make(name)
    return Object.assign(node, { dataset: {}, append: (child: Node) => node.appendChild(child) })
  }) as typeof document.createElement)
}

describe('InfraMapCanvas', () => {
  it('a size notice that arrives once the screen is left throws nothing', async () => {
    let notice = () => {}
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) { notice = callback }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    fakeCanvas()
    const data = { model: null, layout: null, palette: null, related: null, lines: [], shown: { services: true, entries: true } }
    const mounted = await mount(createElement(InfraMapCanvas, { ...props, data: data as never }))
    await mounted.unmount()
    expect(() => notice()).not.toThrow()
  })

  it('writes the place of pods on no node in the chosen language', async () => {
    fakeCanvas()
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
    const data = { model: null, layout: null, palette: {}, related: null, lines: [], shown: { services: true, entries: true } }
    const mounted = await mount(createElement(InfraMapCanvas, { ...props, data: data as never }))
    await act(async () => { drawn.frame(); await new Promise((r) => setTimeout(r, 200)) })
    expect(drawn.names?.unscheduled).toBe('infraMap.notScheduled')
    await mounted.unmount()
  })
  it('looks for places for the names once the view stands still, not on every frame of a turn', async () => {
    fakeCanvas()
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
    const data = { model: null, layout: null, palette: {}, related: null, lines: [], shown: { services: true, entries: true } }
    const mounted = await mount(createElement(InfraMapCanvas, { ...props, data: data as never }))
    drawn.asked = 0
    await act(async () => {
      for (let i = 0; i < 20; i++) { drawn.frame(); await new Promise((r) => setTimeout(r, 5)) }
    })
    expect(drawn.asked).toBe(0)
    await act(async () => { await new Promise((r) => setTimeout(r, 200)) })
    expect(drawn.asked).toBe(1)
    await mounted.unmount()
  })

  it('leaves no timer behind that would look for names once the screen is left', async () => {
    fakeCanvas()
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
    const data = { model: null, layout: null, palette: {}, related: null, lines: [], shown: { services: true, entries: true } }
    const mounted = await mount(createElement(InfraMapCanvas, { ...props, data: data as never }))
    const set = vi.spyOn(window, 'setTimeout')
    const cleared = vi.spyOn(window, 'clearTimeout')
    await act(async () => { drawn.frame() })
    const waiting = set.mock.results.at(-1)?.value
    cleared.mockClear()
    await mounted.unmount()
    expect(cleared).toHaveBeenCalledWith(waiting)
  })

  it('deselects on Escape', async () => {
    fakeCanvas()
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
    const data = { model: null, layout: null, palette: null, related: null, lines: [], shown: { services: true, entries: true } }
    const onSelect = vi.fn()
    const mounted = await mount(createElement(InfraMapCanvas, { ...props, data: data as never, onSelect }))
    const holder = mounted.findAll((n) => !!mounted.props(n).onKeyDown && !!mounted.props(n).onPointerDown)[0]
    ;(mounted.props(holder).onKeyDown as (e: unknown) => void)({ key: 'Escape', preventDefault() {} })
    expect(onSelect).toHaveBeenCalledWith(null)
    await mounted.unmount()
  })

  it('has a chip for each layer that says whether it is drawn', async () => {
    fakeCanvas()
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
    const data = { model: null, layout: null, palette: null, related: null, lines: [], shown: { services: true, entries: false } }
    const onShown = vi.fn()
    const mounted = await mount(createElement(InfraMapCanvas, { ...props, data: data as never, onShown }))
    const chips = mounted.findAll((n) => n.nodeName === 'BUTTON' && 'aria-pressed' in (n.attributes ?? {}) && ['Services', 'Ingresses, HTTPRoutes'].includes(n.textContent))
    expect(chips.map((c) => [c.textContent, c.attributes['aria-pressed']])).toEqual([['Services', 'true'], ['Ingresses, HTTPRoutes', 'false']])
    await mounted.click(chips[1])
    expect(onShown).toHaveBeenCalledWith({ services: true, entries: true })
    await mounted.unmount()
  })
})
