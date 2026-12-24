import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The heatmap's tooltip box (the y histogram and the colour scale) is the single tooltip's: under the pointer in mode single it
// is drawn and the cells carry no title, in mode multi the box is never drawn and the cells keep their titles, in mode none neither the box nor a title is drawn.
// Run in react-dom with a few DOM parts (fakeDom.ts), the pointer moved through the handler React gave the plot area.

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())
vi.mock('uplot', () => ({ default: { sync: () => ({ sub() {}, unsub() {}, pub() {}, plots: [] }) } }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import { byTestId, propsOf, walk, type FakeNode } from './fakeDom'
import HeatmapPanel from './HeatmapPanel'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

let root: Root | null = null
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
})

const frame = (le: string, values: number[]) => ({ refId: 'A', name: le, labels: { le }, times: [0, 60, 120], values })
async function show(tooltip: Record<string, unknown>): Promise<FakeNode> {
  const container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const panel = { kind: 'heatmap', queries: [], options: { tooltip } } as unknown as Panel
  const result = { frames: [frame('0.1', [1, 2, 3]), frame('1', [2, 4, 6])], moreSeries: 0, logs: [], logsTruncated: false }
  await act(async () => { root!.render(createElement(I18nextProvider, { i18n }, createElement(HeatmapPanel, { panel, title: 't', result, fromMs: 0, toMs: 180_000 } as never))) })
  return container
}
const pointerOver = async (container: FakeNode) => {
  const area = byTestId(container, 'heatmap-area') as FakeNode
  const event = { clientX: 40, clientY: 30, buttons: 0, pointerId: 1, currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 60 }) } }
  await act(async () => { propsOf(area)['onPointerMove'](event) })
}
const titles = (container: FakeNode) => walk(container).filter((n) => n.nodeName === 'title').length

describe('the heatmap tooltip box', () => {
  it('is drawn under the pointer in mode single with the y histogram on, and the cells then carry no title', async () => {
    const c = await show({ mode: 'single', yHistogram: true })
    expect(titles(c)).toBe(0)
    await pointerOver(c)
    expect(byTestId(c, 'heatmap-tooltip')).toBeDefined()
    expect(byTestId(c, 'heatmap-tooltip-histogram')).toBeDefined()
  })

  it('is drawn with the colour scale on, in mode single', async () => {
    const c = await show({ mode: 'single', showColorScale: true })
    await pointerOver(c)
    expect(byTestId(c, 'heatmap-tooltip-scale')).toBeDefined()
  })

  it('is never drawn in mode multi, whatever the options ask, and the cells keep their titles', async () => {
    const c = await show({ mode: 'multi', yHistogram: true, showColorScale: true })
    expect(titles(c)).toBeGreaterThan(0)
    await pointerOver(c)
    expect(byTestId(c, 'heatmap-tooltip')).toBeUndefined()
  })

  it('is never drawn in mode none either, and the cells then carry no title', async () => {
    const c = await show({ mode: 'none', yHistogram: true, showColorScale: true })
    await pointerOver(c)
    expect(byTestId(c, 'heatmap-tooltip')).toBeUndefined()
    expect(titles(c)).toBe(0)
  })

  it('is not drawn in mode single with neither the histogram nor the colour scale, and the cells keep their titles', async () => {
    const c = await show({ mode: 'single' })
    expect(titles(c)).toBeGreaterThan(0)
    await pointerOver(c)
    expect(byTestId(c, 'heatmap-tooltip')).toBeUndefined()
  })
})
