import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import { DRAWN_KINDS, type Panel } from '../model'
import { NUMERIC_KINDS, type Frame } from '../queries'
import { PANEL_BODIES } from './bodies'
import { BOX_MAX, boxStats, boxesOf, quantileOf, scaleOf } from './boxplot'
import { HOST_MAX, hostCells } from './hostmap'
import BoxPlotPanel from './BoxPlotPanel'
import HostMapPanel from './HostMapPanel'

// The box plot and the host map are drawn from the series a panel's queries read: no read of their own.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const draw = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, el))

const frame = (name: string, values: (number | null)[]): Frame => ({ refId: 'A', name, labels: {}, times: values.map((_, i) => i), values })
const result = (frames: Frame[]) => ({ frames, moreSeries: 0, logs: [], logsTruncated: false })
const props = (kind: string, frames: Frame[], extra: Partial<Panel> = {}) => ({ panel: { kind, ...extra } as Panel, title: 't', result: result(frames), fromMs: 0, toMs: 1 })

describe('the two kinds are drawn kinds that read numbers', () => {
  it('are in the drawn kinds, the numeric kinds and the bodies', () => {
    for (const kind of ['boxplot', 'hostmap']) {
      expect(DRAWN_KINDS).toContain(kind)
      expect(NUMERIC_KINDS).toContain(kind)
      expect(PANEL_BODIES[kind]).toBeTypeOf('function')
    }
  })
})

describe('box plot numbers', () => {
  it('takes quartiles by interpolation between neighbours', () => {
    expect(quantileOf([1, 2, 3, 4, 5], 0.5)).toBe(3)
    expect(quantileOf([1, 2, 3, 4], 0.5)).toBe(2.5)
    expect(quantileOf([1, 2, 3, 4, 5], 0.25)).toBe(2)
    expect(quantileOf([7], 0.9)).toBe(7)
  })

  it('draws the whiskers within 1.5 boxes and the rest as points', () => {
    const b = boxStats('a', [1, 2, 3, 4, 5, 6, 7, 8, 9, 100, null, NaN])
    expect(b).toMatchObject({ count: 10, min: 1, max: 100, q1: 3.25, median: 5.5, q3: 7.75, whiskerLow: 1, whiskerHigh: 9, outliers: [100] })
    expect(boxStats('none', [null, null])).toBeNull()
  })

  it('leaves out series with no value, caps the boxes and counts the rest', () => {
    const frames = Array.from({ length: BOX_MAX + 3 }, (_, i) => frame(`s${i}`, [1, 2, 3]))
    const r = boxesOf([...frames, frame('empty', [null])])
    expect(r.boxes).toHaveLength(BOX_MAX)
    expect(r.left).toBe(3)
  })

  it('places a value on the scale, the middle when there is no spread', () => {
    expect(scaleOf(5, 0, 10, 100)).toBe(50)
    expect(scaleOf(5, 5, 5, 100)).toBe(50)
  })

  it('draws a box a series with the numbers in words, and says when nothing has a value', () => {
    const html = draw(createElement(BoxPlotPanel, props('boxplot', [frame('web', [1, 2, 3, 4, 5]), frame('api', [10, 20, 30])])))
    expect(html.match(/data-testid="boxplot-box"/g)).toHaveLength(2)
    expect(html).toContain('web: lowest 1, first quartile 2, median 3, third quartile 4, highest 5, from 5 values')
    expect(draw(createElement(BoxPlotPanel, props('boxplot', [frame('x', [null])])))).toContain('boxplot-none')
  })
})

describe('host map cells', () => {
  const thresholds = { thresholds: { mode: 'absolute' as const, steps: [{ value: null, color: 'state-ok' }, { value: 70, color: 'state-warn' }, { value: 90, color: 'state-crit' }] } }

  it('colours a cell by the value\'s threshold and marks the state in words and in the cell', () => {
    const p = { kind: 'hostmap', fieldDefaults: thresholds } as Panel
    const { cells } = hostCells(p, [frame('n1', [10]), frame('n2', [75]), frame('n3', [95]), frame('n4', [null])])
    expect(cells.map((c) => c.state)).toEqual(['ok', 'warn', 'crit', 'none'])
    const html = draw(createElement(HostMapPanel, props('hostmap', [frame('n1', [10]), frame('n2', [75]), frame('n3', [95])], { fieldDefaults: thresholds })))
    expect(html.match(/data-state="(ok|warn|crit)"/g)).toEqual(['data-state="ok"', 'data-state="warn"', 'data-state="crit"'])
    expect(html).toContain('n3: 95, critical')
    expect(html).toContain('×')
  })

  it('draws at most HOST_MAX cells and counts the rest', () => {
    const frames = Array.from({ length: HOST_MAX + 5 }, (_, i) => frame(`n${i}`, [1]))
    const r = hostCells({ kind: 'hostmap' } as Panel, frames)
    expect(r.cells).toHaveLength(HOST_MAX)
    expect(r.left).toBe(5)
    expect(draw(createElement(HostMapPanel, props('hostmap', frames)))).toContain('5 more series are not drawn')
  })

  it('says when there is no series', () => {
    expect(draw(createElement(HostMapPanel, props('hostmap', [])))).toContain('hostmap-none')
  })
})
