import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The pointer readout of a trend and an XY chart leaves out a series the legend hid: no readout over its points, and a
// trend's tooltip lists no row for it. Run in react-dom with a few DOM parts (fakeDom.ts).

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())
vi.mock('uplot', () => ({ default: class {} }))
vi.mock('uplot/dist/uPlot.min.css', () => ({}))
vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import { propsOf, walk, type FakeNode } from './fakeDom'
import TrendPanel from './TrendPanel'
import XYChartPanel from './XYChartPanel'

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

const q = [{ refId: 'A', store: 'prometheus' as const, expr: 'up' }]
const frame = (name: string, values: number[]) => ({ refId: 'A', name, labels: { pod: name }, times: [1, 2, 3], values })
// x is the axis; alpha and beta share its values, alpha's first point is bottom left, beta's first point is top left in the XY chart
const frames = [frame('x', [1, 2, 3]), frame('alpha', [10, 20, 30]), frame('beta', [30, 20, 10])]

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
async function show(Kind: typeof TrendPanel, panel: Panel, answer: object[]) {
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const node = createElement(Kind, { panel, title: 'x', result: { frames: answer, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 40000 } as never)
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node))))
  })
}
const byId = (id: string) => walk(container).filter((n) => n.attributes['data-testid'] === id)
const plot = () => walk(container).find((n) => 'data-track' in n.attributes)!
// the pointer at a place of a 400 by 200 plot
const hover = async (left: number, top: number) => {
  await act(async () => { propsOf(plot()).onPointerMove({ clientX: left, clientY: top, currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 200 }) } }) })
}
const hide = async (i: number) => { await act(async () => { propsOf(byId('xy-legend-dot')[i]).onClick({}) }) }
const tip = () => byId('xy-probe-tip')[0]?.textContent

describe('the pointer readout of an XY chart', () => {
  const panel: Panel = { kind: 'xychart', queries: q }

  it('reads a point of a series the legend shows, and none of a hidden series', async () => {
    await show(XYChartPanel, panel, frames)
    // top left is beta's first point
    await hover(0, 0)
    expect(tip()).toContain('beta')
    await hide(1)
    await hover(0, 0)
    expect(tip()).toBeUndefined()
    // the other series still reads at its own point: bottom left
    await hover(0, 200)
    expect(tip()).toContain('alpha')
  })
})

describe('the pointer readout of a trend', () => {
  const panel: Panel = { kind: 'trend', queries: q }

  it('lists a row for each series at the point and none for a series the legend hid', async () => {
    await show(TrendPanel, panel, [frame('x', [1, 2, 3]), frame('alpha', [10, 20, 30]), frame('beta', [10, 25, 35])])
    // bottom left holds both series' first points; the first series is the one read
    await hover(0, 200)
    expect(tip()).toContain('alpha')
    expect(tip()).toContain('beta')
    await hide(1)
    await hover(0, 200)
    expect(tip()).toContain('alpha')
    expect(tip()).not.toContain('beta')
  })

  it('reads no point of a hidden series', async () => {
    await show(TrendPanel, panel, frames)
    await hover(0, 0)
    expect(tip()).toContain('beta')
    await hide(1)
    await hover(0, 0)
    expect(tip()).toBeUndefined()
  })
})
