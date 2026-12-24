import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Frame } from '../queries'
import type { PanelResult } from './common'
import { PANEL_BODIES } from './bodies'
import { gateKey, seriesCounts, seriesViewKey } from '../bigPicture'

// 5-6: a time series panel with more series or points than a browser draws without stalling waits for "Show anyway".

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const frame = (n: number, points: number): Frame => ({
  refId: 'A', name: `s${n}`, labels: { __name__: 'm' }, times: Array.from({ length: points }, (_, i) => 1_000 + i * 15), values: Array.from({ length: points }, (_, i) => i),
})
const result = (frames: Frame[]): PanelResult => ({ frames, moreSeries: 0, logs: [], logsTruncated: false })
const draw = (res: PanelResult) =>
  renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(PANEL_BODIES.timeseries, { panel: { kind: 'timeseries', title: 'T' }, title: 'T', result: res, fromMs: 0, toMs: 1 })))

describe('the time series panel behind the size gate', () => {
  it('counts the series and all their points', () => {
    expect(seriesCounts([frame(0, 3), frame(1, 5)])).toEqual({ nodes: 2, edges: 8 })
  })

  it('draws an answer within the limits at once', () => {
    const html = draw(result([frame(0, 240), frame(1, 240)]))
    expect(html).not.toContain('data-testid="size-gate"')
    expect(html).toContain('2 series from')
  })

  it('holds back an answer past the points limit, with its numbers and the button, and draws nothing of it', () => {
    const html = draw(result([frame(0, 120_000), frame(1, 120_000)]))
    expect(html).toContain('data-testid="size-gate"')
    expect(html).toContain('data-testid="size-gate-show"')
    expect(html).toContain('2 series and 240000 points')
    expect(html).not.toContain('series from')
  })

  it('holds back an answer past the series limit', () => {
    const html = draw(result(Array.from({ length: 201 }, (_, i) => frame(i, 2))))
    expect(html).toContain('data-over="nodes"')
  })
})

describe('what Show anyway is remembered for', () => {
  it('stays through a refresh that changes the series and points and moves the range, and ends with another query or length', () => {
    const q = [{ refId: 'A', expr: 'up' }]
    const key = (counts: { nodes: number; edges: number }, from: number, to: number, queries: unknown = q) => gateKey(counts, seriesViewKey(queries, from, to))
    const first = key({ nodes: 210, edges: 5000 }, 1_000_000, 4_600_000)
    expect(key({ nodes: 230, edges: 9000 }, 1_030_000, 4_630_000)).toBe(first)
    expect(key({ nodes: 210, edges: 5000 }, 1_000_000, 4_600_000, [{ refId: 'A', expr: 'down' }])).not.toBe(first)
    expect(key({ nodes: 210, edges: 5000 }, 1_000_000, 8_200_000)).not.toBe(first)
  })

  it('is the count alone for a picture that gives no view', () => {
    expect(gateKey({ nodes: 5, edges: 6 })).not.toBe(gateKey({ nodes: 5, edges: 7 }))
  })
})
