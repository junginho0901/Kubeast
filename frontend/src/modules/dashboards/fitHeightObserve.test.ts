import { beforeAll, afterAll, expect, it, vi } from 'vitest'
await vi.hoisted(async () => (await import('@/testing/fakeDom')).installFakeDom())
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { FakeNode } from '@/testing/fakeDom'
import { rowsFor } from './autoHeight'
import FitHeight from './FitHeight'

let height = 100
const frames: (() => void)[] = []
const observers: Watch[] = []
let dropped = 0

// what the browser's observer hands over for these options: an attribute change only when attributes are watched
class Watch {
  options: MutationObserverInit = {}
  constructor(readonly run: () => void) { observers.push(this) }
  observe(_el: unknown, options: MutationObserverInit) { this.options = options }
  disconnect() {}
  takeRecords() { dropped += 1; return [] }
  attribute(name: string) {
    const o = this.options
    if ((o.attributes || o.attributeFilter) && (!o.attributeFilter || o.attributeFilter.includes(name))) this.run()
  }
}

beforeAll(() => {
  vi.stubGlobal('MutationObserver', Watch)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  Object.assign(window, { requestAnimationFrame: (run: () => void) => frames.push(run), cancelAnimationFrame: () => {} })
  const proto = FakeNode.prototype as unknown as Record<string, unknown>
  Object.defineProperty(proto, 'firstElementChild', { configurable: true, get(this: FakeNode) { return this.childNodes.find((n) => n.nodeType === 1) ?? null } })
  proto.querySelectorAll = () => []
  proto.getBoundingClientRect = () => ({ width: 500, height })
})
afterAll(() => vi.unstubAllGlobals())

const measure = async () => { await act(async () => { for (const run of frames.splice(0)) run() }) }

it('measures again when a style in the panel changes, as a dragged column width does', async () => {
  const told: (number | undefined)[] = []
  const container = (document as unknown as { container: () => FakeNode }).container()
  const root = createRoot(container as unknown as Element)
  await act(async () => { root.render(createElement(FitHeight, { id: 'k', active: true, onRows: (_id: string, rows: number | undefined) => told.push(rows), children: createElement('div') })) })
  await measure()
  expect(told).toEqual([rowsFor(100)])
  // the measure writes heights of its own: they must not ask for another
  expect(dropped).toBe(1)
  height = 400
  await act(async () => { observers[0].attribute('style') })
  await measure()
  expect(told[told.length - 1]).toBe(rowsFor(400))
  await act(async () => { root.unmount() })
})
