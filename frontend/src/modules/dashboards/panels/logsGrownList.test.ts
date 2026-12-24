import { afterAll, beforeAll, expect, it, vi } from 'vitest'
await vi.hoisted(async () => (await import('@/testing/fakeDom')).installFakeDom())
vi.mock('@/services/api/client', () => ({ client: { get: vi.fn() } }))
vi.mock('@/modules/dashboards/ai/AskNote', () => ({ default: () => null, AskNoteScope: ({ children }: { children: unknown }) => children }))
// a read that never ends, so nothing but the list's size draws the panel again
vi.mock('@/utils/signalLinks', async (orig) => ({ ...(await orig<typeof import('@/utils/signalLinks')>()), readLineLinks: () => new Promise(() => {}) }))
import { act, createElement, useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '@/modules/dashboards/strings'
import { FakeNode, walk } from '@/testing/fakeDom'
import LogsPanel from './LogsPanel'

const ROW = 20
const i18n = i18next.createInstance()
let listPx = 200
const watched: { run: () => void; el: FakeNode }[] = []
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
  Object.defineProperty(FakeNode.prototype, 'clientHeight', { configurable: true, get(this: FakeNode) { return this.nodeName === 'OL' ? listPx : 0 } })
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly run: () => void) {}
    observe(el: FakeNode) { watched.push({ run: this.run, el }) }
    disconnect() {}
  })
})
afterAll(() => vi.unstubAllGlobals())

const T0 = Date.parse('2026-12-11T10:00:00Z')
const logs = Array.from({ length: 1000 }, (_, i) => ({ ts: new Date(T0 + i * 100).toISOString(), line: `line ${i}`, namespace: 'apps', pod: `web-${i % 2}`, container: 'main' }))
let redraw: () => void = () => {}
function Page() {
  const [n, set] = useState(0)
  redraw = () => set(n + 1)
  useLayoutEffect(() => {}, [n])
  return createElement(LogsPanel, { panel: { kind: 'logs' }, title: 'x', cluster: 'c1', result: { frames: [], moreSeries: 0, logs, logsTruncated: false }, fromMs: T0, toMs: T0 + 600_000 } as never)
}

it('a long list that grows is drawn down to its new bottom', async () => {
  const container = (document as unknown as { container: () => FakeNode }).container()
  const root = createRoot(container as unknown as Element)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => { root.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(Page))))) })
  const drawn = () => walk(container).filter((n) => n.attributes['data-testid'] === 'logs-panel-line').length
  expect(drawn()).toBeLessThan(1000 / 2)
  expect(redraw).toBeTypeOf('function')
  listPx = 1362
  await act(async () => { for (const w of watched) if (w.el.nodeName === 'OL') w.run() })
  expect(drawn() * ROW).toBeGreaterThanOrEqual(1362)
  await act(async () => { root.unmount() })
})
