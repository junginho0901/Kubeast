import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn() }))
vi.mock('./api', () => ({ queryApi: api, QUERY_BASE: '/obs', dashboardsApi: {} }))

import en from '@/i18n/locales/en.json'
import type { HistogramSample } from '@/services/api/types'
import { addDashboardsStrings } from './strings'
import { runRequest, seriesResult, type Frame } from './queries'
import type { PanelResult } from './panels/common'
import NativeHistogramPanel from './panels/NativeHistogramPanel'
import { PANEL_BODIES } from './panels/bodies'
import { areaBars, bucketLabel, heatGrid } from './panels/nativeHistogram'
import { isDrawn } from './model'

// The native histogram panel (6-19): the samples a Prometheus answer holds as "histogram" / "histograms" reach the
// frames and are drawn as bars (one sample) or a time × bucket grid (many).

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

// the buckets of the Prometheus API page's shape: a negative one, the zero bucket, positive ones, one open at the top
const sample = (t: number, k = 1): HistogramSample => ({
  t, count: 10 * k, sum: 35, buckets: [
    { rule: 1, lower: -2, upper: -1, count: 2 * k },
    { rule: 3, lower: -0.5, upper: 0.5, count: 1 * k },
    { rule: 0, lower: 1, upper: 2, count: 4 * k },
    { rule: 0, lower: 2, upper: 4, count: 3 * k },
    { rule: 0, lower: 4, upper: null, count: 1 },
  ],
})
const r = { refId: 'A', end: 100 }

const draw = (frames: Frame[], tableView = false) => {
  const res: PanelResult = { frames, moreSeries: 0, logs: [], logsTruncated: false }
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(NativeHistogramPanel, { panel: { kind: 'nativehistogram' }, title: '', result: res, fromMs: 0, toMs: 1, tableView })))
}
const count = (html: string, s: string) => html.split(s).length - 1

describe('the answer to the frames', () => {
  it('keeps an instant vector sample and a matrix series samples on the frame, and a float series none', () => {
    const out = seriesResult(r, [{ metric: { a: 'x' }, histogram: sample(100) }, { metric: { a: 'y' }, histograms: [sample(70), sample(100)], points: [] }, { metric: { a: 'z' }, value: 3 }], 0)
    expect(out.frames[0].histograms).toHaveLength(1)
    expect(out.frames[1].histograms?.map((h) => h.t)).toEqual([70, 100])
    expect(out.frames[2].histograms).toBeUndefined()
    expect(out.frames[2].values).toEqual([3])
  })

  it('runRequest hands the range and the instant answer through, with one read each', async () => {
    api.range.mockResolvedValue({ available: true, results: [{ metric: {}, points: [], histograms: [sample(70), sample(100)] }] })
    api.instant.mockResolvedValue({ available: true, results: [{ metric: {}, histogram: sample(100) }] })
    const base = { kind: 'prometheus' as const, refId: 'A', cluster: 'c', expr: 'h', start: 0, end: 100, step: 30 }
    const ranged = await runRequest({ ...base, instant: false } as never)
    const instant = await runRequest({ ...base, instant: true } as never)
    expect(ranged.frames[0].histograms).toHaveLength(2)
    expect(instant.frames[0].histograms).toHaveLength(1)
    expect(api.range).toHaveBeenCalledTimes(1)
    expect(api.instant).toHaveBeenCalledTimes(1)
  })
})

describe('the drawing model', () => {
  it('draws bars whose area is the count, and leaves the open-ended bucket out', () => {
    const a = areaBars(sample(1))
    expect(a.bars).toHaveLength(3)
    expect(a.undrawn).toBe(1)
    for (const b of a.bars) expect(b.density * (b.upper - b.lower)).toBeCloseTo(b.count)
    expect(a.zero?.count).toBe(1)
    expect([a.min, a.max]).toEqual([-2, 4])
  })

  // client_golang's default zero threshold is 2^-128 (about 2.94e-39), and the zero bucket may be as narrow as 0
  const golang = (zeroLower: number, zeroUpper: number): HistogramSample => ({
    t: 1, count: 105, sum: 300, buckets: [
      { rule: 3, lower: zeroLower, upper: zeroUpper, count: 5 },
      ...Array.from({ length: 10 }, (_, i) => ({ rule: 0, lower: 2 ** i, upper: 2 ** (i + 1), count: 10 })),
    ],
  })

  it.each([[-2.938735877055719e-39, 2.938735877055719e-39], [0, 0]])('keeps the zero bucket %s..%s apart, so the other ten bars stay visible', (lo, hi) => {
    const a = areaBars(golang(lo, hi))
    expect(a.zero).toEqual({ count: 5, lower: lo, upper: hi })
    expect(a.bars).toHaveLength(10)
    expect(a.undrawn).toBe(0)
    // the scale is the widest-enough bars' density, never the zero bucket's
    expect(a.maxDensity).toBeCloseTo(2.5)
    const heights = a.bars.map((b) => Math.min(1, b.density / a.maxDensity))
    expect(heights.filter((h) => h >= 0.005)).toHaveLength(10)
    expect(a.maxCount).toBe(10)
  })

  it('draws the zero bucket as its own bar next to the ten others', () => {
    const html = draw([{ refId: 'A', name: 'api', labels: {}, times: [], values: [], histograms: [golang(0, 0)] }])
    expect(count(html, 'data-testid="nativehistogram-bar"')).toBe(10)
    expect(count(html, 'data-testid="nativehistogram-zero"')).toBe(1)
    expect(html).toContain('data-testid="nativehistogram-zerotext"')
    expect(html).not.toContain('data-testid="nativehistogram-undrawn"')
  })

  it('makes a grid of time by bucket, the busiest buckets kept past the cap', () => {
    const g = heatGrid([sample(1), sample(2, 2)])
    expect(g.times).toEqual([1, 2])
    expect(g.rows).toHaveLength(5)
    expect(g.counts[g.rows.findIndex((x) => x.lower === 1)]).toEqual([4, 8])
    expect(g.max).toBe(8)
    const cut = heatGrid([sample(1), sample(2, 2)], 2)
    expect(cut.rows).toHaveLength(2)
    expect(cut.rowsCut).toBe(3)
  })

  it('writes a bucket with its boundary rule', () => {
    expect(bucketLabel({ rule: 0, lower: 1, upper: 2, count: 1 })).toBe('(1, 2]')
    expect(bucketLabel({ rule: 1, lower: -2, upper: -1, count: 1 })).toBe('[-2, -1)')
    expect(bucketLabel({ rule: 0, lower: 4, upper: null, count: 1 })).toBe('(4, +Inf]')
  })
})

describe('the panel', () => {
  const frame = (histograms?: HistogramSample[]): Frame => ({ refId: 'A', name: 'api', labels: {}, times: [], values: [], ...(histograms ? { histograms } : {}) })

  it('is a drawn kind with a body', () => {
    expect(isDrawn('nativehistogram')).toBe(true)
    expect(PANEL_BODIES.nativehistogram).toBe(NativeHistogramPanel)
  })

  it('draws one sample as bars and many as cells', () => {
    const bars = draw([frame([sample(100)])])
    expect(count(bars, 'data-testid="nativehistogram-bar"')).toBe(3)
    expect(count(bars, 'data-testid="nativehistogram-zero"')).toBe(1)
    expect(bars).toContain('data-testid="nativehistogram-undrawn"')
    const heat = draw([frame([sample(70), sample(100)])])
    expect(count(heat, 'data-testid="nativehistogram-cell"')).toBe(10)
  })

  it('lists the last sample buckets as a table, and says so when the answer has no histogram', () => {
    expect(count(draw([frame([sample(100)])], true), 'data-testid="nativehistogram-row"')).toBe(5)
    expect(draw([frame()])).toContain('data-testid="nativehistogram-none"')
  })
})
