import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The legend of the trend, XY chart and candlestick panels clicks as a time series legend does: a click on a name keeps
// that series (again: all back), the colour mark or Ctrl or Cmd with the name shows or hides that one, a hidden series is
// not drawn and its entry stays, dimmed, with aria-pressed false. Run in react-dom with a few DOM parts (fakeDom.ts).

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())
vi.mock('uplot', () => ({ default: class {} }))
vi.mock('uplot/dist/uPlot.min.css', () => ({}))
vi.mock('../api',() => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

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
import CandlestickPanel from './CandlestickPanel'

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

const link = { title: 'open ${__field.labels.pod}', url: 'https://example.com/p?x=${__field.labels.pod}' }
const q = [{ refId: 'A', store: 'prometheus' as const, expr: 'up' }]
const frame = (name: string, v: number, n = 2) => ({ refId: 'A', name, labels: { pod: name }, times: Array.from({ length: n }, (_, i) => i + 1), values: Array.from({ length: n }, (_, i) => v + i) })
const rowEnv = { write: (s: string) => s, choose: () => {}, current: () => [], variableNames: [] }

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
// the same root again with another answer, as a refresh gives
async function render(Kind: typeof TrendPanel, panel: Panel, frames: object[], onVisible?: (v: unknown) => void, env: object | undefined = rowEnv) {
  const node = createElement(Kind, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 40000, rowEnv: env, cluster: 'c1', onVisible } as never)
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node))))
  })
}
async function show(Kind: typeof TrendPanel, panel: Panel, frames: object[], onVisible?: (v: unknown) => void, env: object | undefined = rowEnv) {
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  await render(Kind, panel, frames, onVisible, env)
}
const yTop = (id: string) => byId(id)[0].childNodes[0].childNodes[0].textContent
const byId = (id: string) => walk(container).filter((n) => n.attributes['data-testid'] === id)
const names = () => byId('xy-legend-name')
const pressed = () => names().map((n) => n.attributes['aria-pressed'])
const click = async (n: FakeNode, e: object = {}) => { await act(async () => { propsOf(n).onClick(e) }) }

describe.each([
  ['trend', TrendPanel, 'trend-line'],
  ['xychart', XYChartPanel, 'xychart-series'],
] as const)('the legend of a %s panel', (kind, Kind, drawn) => {
  const panel: Panel = { kind, queries: q, fieldDefaults: { links: [link] } }
  // the first frame is the x axis, so these four draw three series
  const frames = [frame('x', 1), frame('a', 2), frame('b', 3), frame('c', 4)]

  it('keeps one series on a name click and brings all back on the second', async () => {
    const seen: unknown[] = []
    await show(Kind, panel, frames, (v) => seen.push(v))
    expect(pressed()).toEqual(['true', 'true', 'true'])
    expect(byId(drawn)).toHaveLength(3)
    await click(names()[1])
    expect(pressed()).toEqual(['false', 'true', 'false'])
    expect(byId(drawn)).toHaveLength(1)
    expect(seen.at(-1)).toEqual({ shown: 1, of: 3 })
    await click(names()[1])
    expect(pressed()).toEqual(['true', 'true', 'true'])
    expect(byId(drawn)).toHaveLength(3)
    expect(seen.at(-1)).toBeUndefined()
  })

  it('hides one series on a colour mark click or Ctrl and a name, and the entry stays', async () => {
    await show(Kind, panel, frames)
    await click(byId('xy-legend-dot')[0])
    expect(pressed()).toEqual(['false', 'true', 'true'])
    expect(byId(drawn)).toHaveLength(2)
    expect(names()).toHaveLength(3)
    await click(byId('xy-legend-dot')[0])
    expect(pressed()).toEqual(['true', 'true', 'true'])
    await click(names()[2], { ctrlKey: true })
    expect(pressed()).toEqual(['true', 'true', 'false'])
    expect(byId(drawn)).toHaveLength(2)
    await click(names()[0], { metaKey: true })
    expect(pressed()).toEqual(['false', 'true', 'false'])
    expect(byId(drawn)).toHaveLength(1)
  })

  it('fits the axes to the series left and leaves the others to the legend', async () => {
    await show(Kind, panel, frames)
    const all = yTop(panel.kind === 'trend' ? 'trend-panel' : 'xychart-panel')
    // the last series has the highest values
    await click(byId('xy-legend-dot')[2])
    expect(yTop(panel.kind === 'trend' ? 'trend-panel' : 'xychart-panel')).not.toBe(all)
    await click(byId('xy-legend-dot')[2])
    expect(yTop(panel.kind === 'trend' ? 'trend-panel' : 'xychart-panel')).toBe(all)
  })

  it('does a Ctrl or Cmd Enter on a name as a Ctrl click, and Enter alone nothing', async () => {
    await show(Kind, panel, frames)
    let prevented = 0
    await act(async () => { propsOf(names()[0]).onKeyDown({ key: 'Enter', ctrlKey: true, preventDefault: () => { prevented++ } }) })
    expect(pressed()).toEqual(['false', 'true', 'true'])
    expect(prevented).toBe(1)
    await act(async () => { propsOf(names()[0]).onKeyDown({ key: 'Enter', metaKey: true, preventDefault: () => { prevented++ } }) })
    expect(pressed()).toEqual(['true', 'true', 'true'])
    await act(async () => { propsOf(names()[0]).onKeyDown({ key: 'Enter', preventDefault: () => { prevented++ } }) })
    expect(pressed()).toEqual(['true', 'true', 'true'])
  })

  it('keeps a hidden series in the legend when the next answer has fewer series', async () => {
    // no value menus
    await show(Kind, { kind, queries: q }, frames, undefined, undefined)
    expect(names()).toHaveLength(3)
    await click(byId('xy-legend-dot')[0])
    expect(pressed()).toEqual(['false', 'true', 'true'])
    await render(Kind, { kind, queries: q }, frames.slice(0, 2), undefined, undefined)
    expect(names()).toHaveLength(1)
    expect(pressed()).toEqual(['false'])
    expect(byId(drawn)).toHaveLength(0)
    await click(byId('xy-legend-dot')[0])
    // all shown again: a legend of one series is drawn as of several
    expect(names()).toHaveLength(1)
    expect(pressed()).toEqual(['true'])
    expect(byId(drawn)).toHaveLength(1)
  })

  it('opens no value menu on the empty plot of a hidden single series', async () => {
    await show(Kind, panel, frames.slice(0, 2))
    expect(walk(container).filter((n) => n.attributes['data-menu'] === 'plot')).toHaveLength(1)
    await click(byId('xy-legend-dot')[0])
    expect(walk(container).filter((n) => n.attributes['data-menu'] === 'plot')).toHaveLength(0)
  })

  it('draws the other series dimmed while an entry is under the pointer or focused', async () => {
    await show(Kind, panel, frames)
    const lines = () => byId(drawn).map((n) => n.attributes['opacity'])
    const entries = () => walk(container).filter((n) => n.nodeName === 'LI' && walk(n).some((m) => m.attributes['data-testid'] === 'xy-legend-name'))
    expect(lines()).toEqual(['1', '1', '1'])
    await act(async () => { propsOf(entries()[1]).onMouseEnter({}) })
    expect(lines()).toEqual(['0.3', '1', '0.3'])
    await act(async () => { propsOf(entries()[1]).onMouseLeave({}) })
    expect(lines()).toEqual(['1', '1', '1'])
    await act(async () => { propsOf(entries()[2]).onFocus({}) })
    expect(lines()).toEqual(['0.3', '0.3', '1'])
    await act(async () => { propsOf(entries()[2]).onBlur({}) })
    expect(lines()).toEqual(['1', '1', '1'])
  })

  it('dims nothing for an entry that is hidden', async () => {
    await show(Kind, panel, frames)
    const lines = () => byId(drawn).map((n) => n.attributes['opacity'])
    const entries = () => walk(container).filter((n) => n.nodeName === 'LI' && walk(n).some((m) => m.attributes['data-testid'] === 'xy-legend-name'))
    await click(byId('xy-legend-dot')[0])
    await act(async () => { propsOf(entries()[0]).onMouseEnter({}) })
    expect(lines()).toEqual(['1', '1'])
  })

  it('keeps the value menu button beside each name', async () => {
    await show(Kind, panel, frames)
    expect(byId('xy-row-menu')).toHaveLength(3)
  })
})

describe('the legend of a candlestick panel', () => {
  const panel: Panel = { kind: 'candlestick', queries: q, fieldDefaults: { links: [link] } }
  const frames = [frame('price', 1, 30)]

  it('hides the candles on a colour mark click and draws them again on the next', async () => {
    await show(CandlestickPanel, panel, frames)
    const before = byId('candle').length
    expect(before).toBeGreaterThan(0)
    expect(pressed()).toEqual(['true'])
    await click(byId('xy-legend-dot')[0])
    expect(pressed()).toEqual(['false'])
    expect(byId('candle')).toHaveLength(0)
    await click(byId('xy-legend-dot')[0])
    expect(byId('candle')).toHaveLength(before)
  })

  it('keeps the legend of a hidden series when its link items go', async () => {
    await show(CandlestickPanel, panel, frames)
    await click(byId('xy-legend-dot')[0])
    await render(CandlestickPanel, { kind: 'candlestick', queries: q }, frames, undefined, undefined)
    expect(pressed()).toEqual(['false'])
    expect(byId('candle')).toHaveLength(0)
    await click(byId('xy-legend-dot')[0])
    expect(byId('candle').length).toBeGreaterThan(0)
  })

  it('keeps the only series on a name click', async () => {
    await show(CandlestickPanel, panel, frames)
    const before = byId('candle').length
    await click(names()[0])
    expect(pressed()).toEqual(['true'])
    expect(byId('candle')).toHaveLength(before)
    await click(names()[0], { ctrlKey: true })
    expect(pressed()).toEqual(['false'])
    expect(byId('candle')).toHaveLength(0)
  })
})
