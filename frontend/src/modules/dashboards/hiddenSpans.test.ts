import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// A trace search that left out matched spans (a grant limited to namespaces) says how many, on an empty panel, over its
// table and to the floating chat, instead of "No data" or a table that reads as the whole answer.

await vi.hoisted(async () => (await import('./panels/fakeDom')).installFakeDom())
vi.mock('uplot', () => ({ default: { sync: () => ({ sub() {}, unsub() {}, pub() {}, plots: [] }) } }))
vi.mock('./panels/bodies', () => ({ PANEL_BODIES: {} }))

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import { traceApi } from './api'
import type { Panel } from './model'
import { byTestId, type FakeNode } from './panels/fakeDom'
import { ReadNote } from './PanelFrame'
import { runRequest, type PanelRequest } from './queries'
import { panelShown } from './panelState'
import { panelReadOf, type PanelRead } from './usePanelResult'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

let root: Root | null = null
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = null
  vi.restoreAllMocks()
})

const empty = { frames: [], moreSeries: 0, logs: [], logsTruncated: false, traces: [] }

describe('matched spans a trace search left out', () => {
  it('are counted from the store answer through the merge of the panel\'s queries', async () => {
    vi.spyOn(traceApi, 'search').mockResolvedValue({ traces: [], hidden: 3 })
    const r = { kind: 'traceSearch', refId: 'A', cluster: 'c1', expr: '{}', start: 's', end: 'e', limit: 20, spss: 3 } as unknown as PanelRequest
    const one = await runRequest(r)
    expect(one.hiddenSpans).toBe(3)
    const snapshot = (refId: string) => ({ refId, data: one, failed: false, pending: false, dataUpdatedAt: 1 })
    expect(panelReadOf(null, [snapshot('A'), snapshot('B')] as never).read.result?.hiddenSpans).toBe(6)
  })
  it('are told to the chat, also where no trace was left to draw', () => {
    const read = { result: { ...empty, hiddenSpans: 3 }, loading: false, refreshing: false, unavailable: false } as unknown as PanelRead
    expect(panelShown(read, 't', 'table')).toMatchObject({ state: 'no_data', hidden_spans: 3 })
  })
  it('are what an empty panel says, not "No data"', async () => {
    const container = (document as unknown as { container: () => FakeNode }).container()
    root = createRoot(container as unknown as Element)
    const read = { result: { ...empty, hiddenSpans: 3 }, loading: false, refreshing: false, unavailable: false }
    await act(async () => {
      root!.render(createElement(I18nextProvider, { i18n }, createElement(ReadNote, { panel: { kind: 'table', queries: [], options: {} } as unknown as Panel, read: read as never })))
    })
    expect((byTestId(container, 'panel-traces-hidden') as FakeNode | null)?.textContent).toContain('3 matched spans are left out')
  })
})
