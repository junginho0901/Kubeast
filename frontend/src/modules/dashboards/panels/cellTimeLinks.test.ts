import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// A click on a heatmap cell, a state block or a status cell writes ${__value.time} from that cell's own time. Run in
// react-dom with a few DOM parts (fakeDom.ts); the menu only lists the addresses it was given.

await vi.hoisted(async () => (await import('./fakeDom')).installFakeDom())

vi.mock('uplot', () => ({ default: class { static paths = {}; static pxRatio = 1; static tzDate = (d: Date) => d } }))
vi.mock('uplot/dist/uPlot.min.css', () => ({}))
vi.mock('../screenHooks', () => ({ resolveColor: (c: string) => c, useForcedColors: () => false }))
vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))
vi.mock('./ValueMenu', async () => {
  const react = await import('react')
  const ValueMenu = (props: { items: { links: Array<{ target: { href?: string; path?: string } }> }; listTestId?: string }) =>
    react.createElement('div', { 'data-testid': props.listTestId ?? 'value-menu' }, props.items.links.map((l, i) => react.createElement('a', { key: i, href: l.target.href ?? l.target.path })))
  return { ValueMenu, ValueMenuButton: () => null }
})

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import { heatmapGrid } from './distribution'
import { stateRows } from './states'
import { propsOf, walk, type FakeNode } from './fakeDom'
import HeatmapPanel from './HeatmapPanel'
import StateTimelinePanel from './StateTimelinePanel'
import StatusHistoryPanel from './StatusHistoryPanel'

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

const FROM = 1_000_000
const TO = 1_000_000 + 4_000_000
const rowEnv = { write: (s: string) => s, choose: () => {}, current: () => [], variableNames: [] }
const links = [{ title: 'go', url: 'https://example.com/?t=${__value.time}' }]
const q = [{ refId: 'A', store: 'prometheus' as const, expr: 'up' }]
const times = [1_000, 2_000, 3_000, 4_000]
const frames = [{ refId: 'A', name: 'a', labels: { pod: 'a' }, times, values: [1, 1, 2, 2] }]

async function show(Kind: unknown, panel: Panel) {
  container = (document as unknown as { container: () => FakeNode }).container()
  root = createRoot(container as unknown as Element)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const node = createElement(Kind as never, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: FROM, toMs: TO, rowEnv, cluster: 'c1' } as never)
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, node))))
  })
}
const hrefs = () => walk(container).filter((n) => n.nodeName === 'A').map((n) => n.attributes['href'])
const byId = (id: string) => walk(container).filter((n) => n.attributes['data-testid'] === id)

describe('the time a cell writes into a link', () => {
  it('is the heatmap cell\'s own time', async () => {
    const panel: Panel = { kind: 'heatmap', queries: q, fieldDefaults: { links } }
    const grid = heatmapGrid(panel, frames as never)
    await show(HeatmapPanel, panel)
    const area = byId('heatmap-area')[0]
    const at = { clientX: 1, clientY: 1, button: 0, currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }), setPointerCapture() {} } }
    await act(async () => { propsOf(area).onPointerDown(at) })
    await act(async () => { propsOf(area).onPointerUp(at) })
    expect(hrefs()).toEqual([`https://example.com/?t=${grid.times[0] * 1000}`])
  })

  it('is the state block\'s start', async () => {
    const panel: Panel = { kind: 'state-timeline', queries: q, fieldDefaults: { links } }
    const rows = stateRows(panel, frames as never, FROM, TO, true).rows
    await show(StateTimelinePanel, panel)
    const spans = byId('state-span')
    expect(spans.length).toBeGreaterThan(1)
    await act(async () => { propsOf(spans[1]).onClick({ clientX: 1, clientY: 1 }) })
    expect(hrefs()).toEqual([`https://example.com/?t=${rows[0].spans.filter((s) => s.token)[1].fromSec * 1000}`])
  })

  it('is the status cell\'s start', async () => {
    const panel: Panel = { kind: 'status-history', queries: q, fieldDefaults: { links } }
    await show(StatusHistoryPanel, panel)
    const cells = byId('history-cell')
    expect(cells.length).toBeGreaterThan(1)
    const n = byId('history-row')[0].attributes['data-cells']
    const j = 1
    await act(async () => { propsOf(cells[j]).onClick({ clientX: 1, clientY: 1 }) })
    expect(hrefs()).toEqual([`https://example.com/?t=${FROM + (j * (TO - FROM)) / Number(n)}`])
  })
})
