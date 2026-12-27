// The canvas's size callback: the browser may call it after the box is gone and before the effect is cleaned up.
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
const sizes = vi.hoisted(() => [] as [number, number][])
vi.mock('@/pages/infra-map/scene', () => ({
  createScene: () => ({ setData: () => {}, setSize: (w: number, h: number) => sizes.push([w, h]), view: () => {}, dispose: () => {} }),
}))

import { mount } from '@/testing/renderTest'
import { createElement } from 'react'
import InfraMapCanvas from './InfraMapCanvas'

const real = globalThis.ResizeObserver
afterEach(() => { globalThis.ResizeObserver = real; vi.restoreAllMocks() })

describe('InfraMapCanvas', () => {
  it('a size notice that arrives once the screen is left throws nothing', async () => {
    let notice = () => {}
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) { notice = callback }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    // what the fake DOM of the tests has not: a canvas's dataset and append
    const make = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation(((name: string) => {
      const node = make(name)
      return Object.assign(node, { dataset: {}, append: (child: Node) => node.appendChild(child) })
    }) as typeof document.createElement)
    const data = { model: null, layout: null, palette: null, related: null, lines: [], shown: { services: true, entries: true } }
    const mounted = await mount(createElement(InfraMapCanvas, { data: data as never, selected: null, label: 'map', strict: true, onSelect: () => {}, onUnavailable: () => {}, onLost: () => {} }))
    await mounted.unmount()
    expect(() => notice()).not.toThrow()
  })
})
