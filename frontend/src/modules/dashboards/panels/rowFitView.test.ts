import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The measured sizes reach what is drawn: a rows list's height sets each row's least height, and a bar chart's width sets
// how many moment labels it writes. The page's resize observer is replaced by one the test drives.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))
vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import { createElement } from 'react'
import { mount, type Mounted } from '../renderTest'
import type { Panel } from '../model'
import type { PanelProps } from './common'
import BarChartPanel from './BarChartPanel'
import StateTimelinePanel from './StateTimelinePanel'
import StatusHistoryPanel from './StatusHistoryPanel'
import { rowsOverflowPx } from './axisFit'

class FakeResizeObserver {
  static all: { callback: (e: { contentRect: { width: number; height: number } }[]) => void }[] = []
  constructor(callback: (e: { contentRect: { width: number; height: number } }[]) => void) { FakeResizeObserver.all.push({ callback }) }
  observe() {}
  disconnect() {}
}
beforeEach(() => {
  FakeResizeObserver.all = []
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  // a bar's <title> is hoisted by react to the document's head, which renderTest's document leaves out: the body takes it
  const doc = document as unknown as { head?: unknown; body: unknown }
  doc.head = doc.body
})
// not vi.unstubAllGlobals: it would take renderTest's window and document with it
afterEach(() => vi.stubGlobal('ResizeObserver', undefined))

const at = 1_700_000_000
const q = [{ refId: 'A', store: 'prometheus' as const, expr: 'up' }]
const frame = (name: string, n = 1) => ({ refId: 'A', name, labels: { pod: name }, times: Array.from({ length: n }, (_, i) => at + i * 120), values: Array.from({ length: n }, () => 1) })
const props = (panel: Panel, frames: object[]): PanelProps => ({ panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: at * 1000, toMs: (at + 3000) * 1000 })
const resize = async (width: number, height: number) => {
  const { act } = await import('react')
  await act(async () => { for (const o of FakeResizeObserver.all) o.callback([{ contentRect: { width, height } }]) })
}

describe.each([
  ['state timeline', StateTimelinePanel, { kind: 'state-timeline' as const, queries: q }, 'state-row'],
  ['status history', StatusHistoryPanel, { kind: 'status-history' as const, queries: q }, 'history-row'],
] as const)('the %s rows once the list is measured', (_, Kind, panel, row) => {
  const frames = (n: number) => Array.from({ length: n }, (_x, i) => frame(`pod-${i}`, 3))
  const heights = (m: Mounted) => m.findAll((n) => n.attributes['data-testid'] === row).map((n) => n.style.minHeight)

  it('are as tall as the room gives, and the list of the QA panel (9 rows, 198 px of content) overflows by nothing', async () => {
    const m = await mount(createElement(Kind, props(panel, frames(9))))
    expect(new Set(heights(m))).toEqual(new Set(['20px']))
    await resize(400, 198)
    expect(new Set(heights(m))).toEqual(new Set(['18px']))
    expect(rowsOverflowPx(198, 9)).toBe(0)
    await m.unmount()
  })

  it('keep 16 px at least, where 11 rows no longer fit (the list then scrolls from its top)', async () => {
    const m = await mount(createElement(Kind, props(panel, frames(11))))
    await resize(400, 198)
    expect(new Set(heights(m))).toEqual(new Set(['16px']))
    expect(rowsOverflowPx(198, 11)).toBeGreaterThan(0)
    await m.unmount()
  })
})

describe('the bar chart with moments on x once it is measured', () => {
  const panel: Panel = { kind: 'barchart', queries: q, options: { xField: 'time', orientation: 'vertical' } }
  const shown = (m: Mounted) => m.findAll((n) => n.attributes['data-testid'] === 'barchart-moment' && n.childNodes.some((c) => c.attributes?.['aria-hidden'] === 'true'))

  it('writes every few moments where a slot is narrower than a label, and keeps each whole moment for a screen reader', async () => {
    const m = await mount(createElement(BarChartPanel, props(panel, [frame('a', 12), frame('b', 12)])))
    expect(shown(m)).toHaveLength(12)
    await resize(240, 160)
    // 240 px / 12 bars = 20 px a slot, a label 64 px: every fourth, and the last (11) is not one of them
    expect(shown(m)).toHaveLength(3)
    const all = m.findAll((n) => n.attributes['data-testid'] === 'barchart-moment')
    expect(all).toHaveLength(12)
    for (const n of all) expect(n.textContent).toMatch(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/)
    await m.unmount()
  })
})
