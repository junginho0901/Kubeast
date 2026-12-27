// The canvas on a stand-in scene: the size callback the browser may call after the box is gone, and the names written over it.
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
const drawn = vi.hoisted(() => ({ frame: () => {}, names: null as null | Record<string, string> }))
vi.mock('@/pages/infra-map/scene', () => ({
  createScene: (_: unknown, options: { onFrame: () => void }) => {
    drawn.frame = options.onFrame
    return { setData: () => {}, setSize: () => {}, view: () => {}, project: () => null, dispose: () => {} }
  },
}))
vi.mock('@/pages/infra-map/labels', () => ({
  labelsOf: (_p: unknown, _d: unknown, names: Record<string, string>) => { drawn.names = names; return [] },
  placeLabels: () => [],
}))

import { mount } from '@/testing/renderTest'
import { act, createElement } from 'react'
import InfraMapCanvas from './InfraMapCanvas'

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
    const mounted = await mount(createElement(InfraMapCanvas, { data: data as never, selected: null, label: 'map', strict: true, onSelect: () => {}, onUnavailable: () => {}, onLost: () => {} }))
    await mounted.unmount()
    expect(() => notice()).not.toThrow()
  })

  it('writes the place of pods on no node in the chosen language', async () => {
    fakeCanvas()
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
    const data = { model: null, layout: null, palette: {}, related: null, lines: [], shown: { services: true, entries: true } }
    const mounted = await mount(createElement(InfraMapCanvas, { data: data as never, selected: null, label: 'map', strict: true, onSelect: () => {}, onUnavailable: () => {}, onLost: () => {} }))
    await act(async () => drawn.frame())
    expect(drawn.names?.unscheduled).toBe('infraMap.notScheduled')
    await mounted.unmount()
  })
})
