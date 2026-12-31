import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The legend of the bar chart, pie and histogram panels clicks as a time series legend does: a click on a name keeps that
// series (again: all back), Ctrl or Cmd and a name, or the colour mark, show or hide one, a series hidden from the drawing in
// the panel settings (an override's hideFrom.viz) is dimmed, aria-disabled and left alone, and what a click hides is out of
// the drawing's input (no bar, slice or bin of it is drawn; the stack, the shares and the axis are of the series left). A
// legend of a histogram is drawn without any link. Run in react-dom with a few DOM parts (fakeDom.ts).

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())
vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
// the histogram reads the time series' axis settings, and uPlot asks the window for matchMedia as soon as it is loaded
vi.mock('uplot', () => ({ default: class {} }))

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
import BarChartPanel from './BarChartPanel'
import HistogramPanel from './HistogramPanel'
import PieChartPanel from './PieChartPanel'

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

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const q = [{ refId: 'A', store: 'prometheus' as const, expr: 'up' }]
async function show(Kind: typeof BarChartPanel, panel: Panel, frames: object[], onVisible?: (v: unknown) => void) {
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const node = createElement(Kind, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 40000, onVisible } as never)
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node))))
  })
}
const byId = (id: string) => walk(container).filter((n) => n.attributes['data-testid'] === id)
const click = async (n: FakeNode, e: object = {}) => { await act(async () => { propsOf(n).onClick(e) }) }
const pressed = (prefix: string) => byId(`${prefix}-legend-name`).map((n) => n.attributes['aria-pressed'])

// two value series (queries A and B) over one category
const bars = [
  { refId: 'A', name: 'x', labels: {}, times: [1], values: [3] },
  { refId: 'B', name: 'x', labels: {}, times: [1], values: [9] },
  { refId: 'C', name: 'x', labels: {}, times: [1], values: [6] },
]

describe('the legend of a bar chart', () => {
  const base = { orientation: 'vertical' }
  const panel: Panel = { kind: 'barchart', queries: q, options: base }

  it('keeps one series on a name click and brings all back on the second', async () => {
    const seen: unknown[] = []
    await show(BarChartPanel, panel, bars, (v) => seen.push(v))
    expect(pressed('barchart')).toEqual(['true', 'true', 'true'])
    expect(byId('barchart-bar')).toHaveLength(3)
    await click(byId('barchart-legend-name')[1])
    expect(pressed('barchart')).toEqual(['false', 'true', 'false'])
    // the bars of the other series are not drawn at all
    expect(byId('barchart-bar')).toHaveLength(1)
    expect(seen.at(-1)).toEqual({ shown: 1, of: 3 })
    await click(byId('barchart-legend-name')[1])
    expect(pressed('barchart')).toEqual(['true', 'true', 'true'])
    expect(byId('barchart-bar')).toHaveLength(3)
    expect(seen.at(-1)).toBeUndefined()
  })

  it('hides one series on Ctrl or Cmd and a name or on the colour mark, and the entry stays', async () => {
    await show(BarChartPanel, panel, bars)
    await click(byId('barchart-legend-name')[0], { ctrlKey: true })
    expect(pressed('barchart')).toEqual(['false', 'true', 'true'])
    expect(byId('barchart-bar')).toHaveLength(2)
    await click(byId('barchart-legend-dot')[2])
    expect(pressed('barchart')).toEqual(['false', 'true', 'false'])
    expect(byId('barchart-bar')).toHaveLength(1)
    expect(byId('barchart-legend-name')).toHaveLength(3)
    await click(byId('barchart-legend-name')[0], { metaKey: true })
    await click(byId('barchart-legend-dot')[2])
    expect(byId('barchart-bar')).toHaveLength(3)
  })

  it('stacks the series left again and fits the axis to them', async () => {
    const stacked: Panel = { ...panel, options: { ...base, stacking: 'normal' } }
    await show(BarChartPanel, stacked, bars)
    const heights = () => byId('barchart-bar').map((n) => n.attributes['data-percent'])
    const all = heights()
    await click(byId('barchart-legend-name')[0])
    // one series left: its bar fills the axis, which is its own value now
    expect(heights()).toEqual(['100.0'])
    expect(all).not.toEqual(heights())
  })

  it('draws a legend of one series by default, and none where showLegend is false', async () => {
    await show(BarChartPanel, panel, [bars[0]])
    expect(byId('barchart-legend-name')).toHaveLength(1)
    await act(async () => { root?.unmount() })
    await show(BarChartPanel, { ...panel, options: { ...base, legend: { showLegend: false } } }, [bars[0]])
    expect(byId('barchart-legend')).toHaveLength(0)
  })

  it('leaves a series whose override hides it from the legend out of the rows and the count, and a click on another hides it too', async () => {
    // one frame a series name of its own: the override matches the series' first frame
    const named = [
      { refId: 'A', name: 'a1', labels: {}, times: [1], values: [3] },
      { refId: 'B', name: 'b1', labels: {}, times: [1], values: [9] },
      { refId: 'C', name: 'c1', labels: {}, times: [1], values: [6] },
    ]
    const hidden: Panel = { ...panel, overrides: [{ matcher: { kind: 'byName', value: 'a1' }, set: { 'custom.hideFrom': { legend: true } } }] } as Panel
    await show(BarChartPanel, hidden, named)
    expect(byId('barchart-legend-name').map((n) => n.textContent)).toEqual(['B', 'C'])
    expect(byId('barchart-bar')).toHaveLength(3)
    await click(byId('barchart-legend-name')[0])
    // "show only B": the series the legend leaves out is not drawn either
    expect(byId('barchart-bar')).toHaveLength(1)
    await click(byId('barchart-legend-name')[0])
    expect(byId('barchart-bar')).toHaveLength(3)
  })

  it('has a colour mark that is a button with aria-pressed, which hides and shows its series', async () => {
    await show(BarChartPanel, panel, bars)
    const dots = byId('barchart-legend-dot')
    expect(dots.map((n) => n.nodeName)).toEqual(['BUTTON', 'BUTTON', 'BUTTON'])
    expect(dots.map((n) => n.attributes['aria-pressed'])).toEqual(['true', 'true', 'true'])
    await click(dots[1])
    expect(byId('barchart-legend-dot').map((n) => n.attributes['aria-pressed'])).toEqual(['true', 'false', 'true'])
    expect(byId('barchart-bar')).toHaveLength(2)
  })

  it('writes the calculations as columns, sorts by a head, and puts the legend on the right', async () => {
    const withCalcs: Panel = { ...panel, options: { ...base, legend: { displayMode: 'table', placement: 'right', calcs: ['max'] } } }
    await show(BarChartPanel, withCalcs, bars)
    expect(byId('barchart-legend-box')[0].attributes['data-legend-side']).toBe('right')
    expect(byId('barchart-legend-value').map((n) => n.textContent)).toEqual(['3', '9', '6'])
    await click(byId('barchart-legend-sort')[0])
    expect(byId('barchart-legend-name').map((n) => n.textContent)).toEqual(['B', 'C', 'A'])
  })

  it('gives a right legend the width as written, a number as px, and its own cap where the width is no CSS', async () => {
    const width = async (w: unknown) => {
      await show(BarChartPanel, { ...panel, options: { ...base, legend: { placement: 'right', width: w } } }, bars)
      const style = (byId('barchart-legend-box')[0].style ?? {}) as Record<string, string>
      await act(async () => { root?.unmount() })
      root = null
      return style
    }
    expect((await width('max(200px, 20%)')).width).toBe('max(200px, 20%)')
    expect((await width(180)).width).toBe('180px')
    // no CSS width ("0"): the 40% cap stands
    const own = await width('0')
    expect(own.maxWidth).toBe('40%')
    expect(own.width).toBeFalsy()
  })

  it('lists the first rows under a limit and all of them after Show all', async () => {
    const limited: Panel = { ...panel, options: { ...base, legend: { limit: 2 } } }
    await show(BarChartPanel, limited, bars)
    expect(byId('barchart-legend-name')).toHaveLength(2)
    await click(byId('barchart-legend-more')[0])
    expect(byId('barchart-legend-name')).toHaveLength(3)
  })
})

describe('the legend of a pie chart', () => {
  const panel: Panel = { kind: 'piechart', queries: q }
  const slices = [
    { refId: 'A', name: 'a', labels: { pod: 'a' }, times: [1], values: [10] },
    { refId: 'A', name: 'b', labels: { pod: 'b' }, times: [1], values: [30] },
    { refId: 'A', name: 'c', labels: { pod: 'c' }, times: [1], values: [60] },
  ]
  const shares = () => byId('piechart-slice').map((n) => n.attributes['data-percent'])

  it('keeps one slice on a name click, whose share is then the whole, and brings all back', async () => {
    await show(PieChartPanel, panel, slices)
    expect(shares()).toEqual(['10.0', '30.0', '60.0'])
    await click(byId('piechart-legend-name')[2])
    expect(pressed('piechart')).toEqual(['false', 'false', 'true'])
    expect(shares()).toEqual(['100.0'])
    await click(byId('piechart-legend-name')[2])
    expect(shares()).toEqual(['10.0', '30.0', '60.0'])
  })

  it('hides one slice on Ctrl and a name and counts the shares of the others', async () => {
    await show(PieChartPanel, panel, slices)
    await click(byId('piechart-legend-name')[2], { ctrlKey: true })
    expect(shares()).toEqual(['25.0', '75.0'])
    await click(byId('piechart-legend-dot')[0])
    expect(shares()).toEqual(['100.0'])
  })

  it('leaves a slice an override hides from the drawing dimmed, aria-disabled and unclicked', async () => {
    const locked: Panel = { ...panel, overrides: [{ matcher: { kind: 'byName', value: 'b' }, set: { 'custom.hideFrom': { viz: true } } }] } as Panel
    await show(PieChartPanel, locked, slices)
    expect(shares()).toEqual(['14.3', '85.7'])
    const names = byId('piechart-legend-name')
    expect(names[1].attributes['aria-disabled']).toBe('true')
    expect(names[1].attributes['aria-pressed']).toBe('false')
    await click(names[1])
    await click(byId('piechart-legend-dot')[1])
    expect(shares()).toEqual(['14.3', '85.7'])
    expect(pressed('piechart')).toEqual(['true', 'false', 'true'])
  })

  it('writes the value and the share in a table, and no calculation column (a pie\'s legend has Value and Percent only)', async () => {
    const withValues: Panel = { ...panel, options: { legend: { values: ['value', 'percent'], displayMode: 'table', calcs: ['max'] } } }
    await show(PieChartPanel, withValues, slices)
    expect(byId('piechart-legend-value').map((n) => n.textContent)).toEqual(['10', '10.0%', '30', '30.0%', '60', '60.0%'])
  })

  it('writes the share of the slices drawn, and none for a slice that is hidden, so the column adds up to 100', async () => {
    const withShare: Panel = { ...panel, options: { legend: { values: ['percent'] } } }
    await show(PieChartPanel, withShare, slices)
    expect(byId('piechart-legend-value').map((n) => n.textContent)).toEqual(['10.0%', '30.0%', '60.0%'])
    await click(byId('piechart-legend-name')[2], { ctrlKey: true })
    expect(byId('piechart-legend-value').map((n) => n.textContent)).toEqual(['25.0%', '75.0%', ''])
  })

  it('names a narrow slice that an override leaves out of the legend under the pie, and draws no legend where every slice is left out', async () => {
    const thin = [
      { refId: 'A', name: 'a', labels: { pod: 'a' }, times: [1], values: [2] },
      { refId: 'A', name: 'b', labels: { pod: 'b' }, times: [1], values: [49] },
      { refId: 'A', name: 'c', labels: { pod: 'c' }, times: [1], values: [49] },
    ]
    const hide = (...names: string[]) => names.map((n) => ({ matcher: { kind: 'byName', value: n }, set: { 'custom.hideFrom': { legend: true } } }))
    await show(PieChartPanel, { ...panel, options: { displayLabels: ['name'] }, overrides: hide('a') } as Panel, thin)
    expect(byId('piechart-legend-name').map((n) => n.textContent)).toEqual(['b', 'c'])
    expect(byId('piechart-narrow')[0].textContent).toBe('a')
    await act(async () => { root?.unmount() })
    await show(PieChartPanel, { ...panel, options: { displayLabels: ['name'] }, overrides: hide('a', 'b', 'c') } as Panel, thin)
    expect(byId('piechart-legend-box')).toHaveLength(0)
    expect(byId('piechart-slice')).toHaveLength(3)
  })

  it('lets the keys hide a slice where the name is the variable button: the colour mark is a button', async () => {
    const chosen: string[] = []
    const rowEnv = { write: (s: string) => s, choose: (_: string, v: string[]) => { chosen.push(...v) }, current: () => [], variableNames: ['ns'] }
    const withSelect = { ...panel, ext: { 'kubeast.rowSelect': { column: 'name', variable: 'ns' } } } as Panel
    container = (document as unknown as { container: () => FakeNode }).container()
    root = createRoot(container as unknown as Element)
    await act(async () => {
      root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n },
        createElement(PieChartPanel, { panel: withSelect, title: 'x', result: { frames: slices, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 40000, rowEnv, cluster: 'c1' } as never)))))
    })
    expect(byId('piechart-select')).toHaveLength(3)
    const dots = byId('piechart-legend-dot')
    expect(dots.map((n) => n.nodeName)).toEqual(['BUTTON', 'BUTTON', 'BUTTON'])
    await click(dots[0])
    expect(shares()).toEqual(['33.3', '66.7'])
    expect(byId('piechart-legend-dot')[0].attributes['aria-pressed']).toBe('false')
    expect(chosen).toEqual([])
  })
})

describe('the legend of a histogram', () => {
  const panel: Panel = { kind: 'histogram', queries: q }
  // two series whose values fall in different bins
  const frames = [
    { refId: 'A', name: 'a', labels: { pod: 'a' }, times: [1, 2, 3], values: [1, 1, 1] },
    { refId: 'A', name: 'b', labels: { pod: 'b' }, times: [1, 2, 3], values: [9, 9, 9] },
  ]
  const drawn = () => byId('histogram-bar').map((n) => n.attributes['data-count'])

  it('is drawn with no link, and a name click keeps that series\' bars only', async () => {
    await show(HistogramPanel, panel, frames)
    expect(byId('histogram-legend-name')).toHaveLength(2)
    expect(drawn()).toEqual(['3', '3'])
    await click(byId('histogram-legend-name')[0])
    expect(pressed('histogram')).toEqual(['true', 'false'])
    expect(drawn()).toEqual(['3'])
    await click(byId('histogram-legend-name')[0])
    expect(drawn()).toEqual(['3', '3'])
  })

  it('draws the other series fainter while a legend row is under the pointer, and all as they were after it', async () => {
    await show(HistogramPanel, panel, frames)
    const opacities = () => byId('histogram-bar').map((n) => Number(n.attributes['fill-opacity']))
    const [a0, b0] = opacities()
    expect(a0).toBe(b0)
    await act(async () => { propsOf(byId('histogram-legend-row')[0]).onMouseEnter({}) })
    const [a1, b1] = opacities()
    expect(a1).toBe(a0)
    expect(b1).toBeLessThan(b0)
    await act(async () => { propsOf(byId('histogram-legend-row')[0]).onMouseLeave({}) })
    expect(opacities()).toEqual([a0, b0])
  })

  it('hides one series on Ctrl and a name, and not with the legend hidden', async () => {
    await show(HistogramPanel, panel, frames)
    await click(byId('histogram-legend-name')[1], { ctrlKey: true })
    expect(drawn()).toEqual(['3'])
    await act(async () => { root?.unmount() })
    await show(HistogramPanel, { ...panel, options: { legend: { showLegend: false } } }, frames)
    expect(byId('histogram-legend')).toHaveLength(0)
    expect(drawn()).toEqual(['3', '3'])
  })
})
