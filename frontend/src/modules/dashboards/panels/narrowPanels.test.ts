import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import type { Frame } from '../queries'
import type { PanelProps, PanelResult } from './common'
import GaugePanel from './GaugePanel'
import PieChartPanel from './PieChartPanel'
import StatPanel from './StatPanel'
import { PIE_LABEL_FONT, pieLabelFont, pieLabelsKept } from './distribution'

// A panel in a narrow card (N2, N4, N5 of the 12-13 sweep): the pie legend keeps its names, the gauge and stat shrink to the card, the pie's labels stop growing and never cover each other.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const frame = (name: string, values: number[]): Frame => ({ refId: 'A', name, labels: {}, times: values.map((_, i) => 1_000 + i * 30), values })
const result = (frames: Frame[]): PanelResult => ({ frames, moreSeries: 0, logs: [], logsTruncated: false })
const draw = (Kind: ComponentType<PanelProps>, panel: Panel, res: PanelResult) =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(Kind, { panel, title: '', result: res, fromMs: 0, toMs: 600_000 })))

describe('pie legend (N2)', () => {
  const html = () => draw(PieChartPanel, { kind: 'piechart', options: { legend: { values: ['value', 'percent'] } } }, result([frame('kube-system', [3]), frame('monitoring', [1])]))

  // v090-checks X8 (1024 wide): a row with a value and a share is one line, 24 px at most; the name gives way (an ellipsis), the value and the share stay at its right
  it('keeps the row on one line and shrinks the name first (flex-1, truncated), unless the legend overflow is wrap', () => {
    expect(html()).toContain('flex-nowrap')
    expect(html()).not.toMatch(/(^|[ "])flex-wrap([ "]|$)/)
    expect(html()).toContain('max-w-full flex-1 items-center gap-1.5 min-w-0')
    expect(html()).toContain('min-w-0 truncate')
    const wrapped = draw(PieChartPanel, { kind: 'piechart', options: { legend: { values: ['value', 'percent'], overflow: 'wrap' } } }, result([frame('kube-system', [3]), frame('monitoring', [1])]))
    expect(wrapped).toContain('flex-wrap')
    expect(wrapped).toContain('max-w-full flex-1 items-center gap-1.5 min-w-[2rem]')
  })

  it('keeps the value and the share from shrinking', () => {
    expect(html().match(/shrink-0 font-mono text-fg-neutral/g)).toHaveLength(4)
  })
})

describe('gauge and stat in a narrow card (N4)', () => {
  it('scale their columns down to the card instead of a fixed minimum', () => {
    expect(draw(GaugePanel, { kind: 'gauge' }, result([frame('a', [20])]))).toContain('minmax(min(120px, 100%), 1fr)')
    expect(draw(StatPanel, { kind: 'stat' }, result([frame('a', [20])]))).toContain('minmax(min(80px, 100%), 1fr)')
    expect(draw(StatPanel, { kind: 'stat' }, result([frame('a', [20]), frame('b', [3])]))).toContain('minmax(min(120px, 100%), 1fr)')
  })
})

describe('pie slice labels (N5)', () => {
  it('stop at 12 screen pixels however large the picture grows', () => {
    expect(pieLabelFont(100)).toBe(PIE_LABEL_FONT)
    expect((pieLabelFont(450) * 450) / 100).toBeCloseTo(12)
    expect((pieLabelFont(900) * 900) / 100).toBeCloseTo(12)
  })

  it('leave off a label that would cover one kept before it', () => {
    const boxes = [{ x: 50, y: 50, w: 20, h: 6 }, { x: 55, y: 52, w: 20, h: 6 }, { x: 50, y: 80, w: 20, h: 6 }]
    expect(pieLabelsKept(boxes)).toEqual([0, 2])
  })
})
