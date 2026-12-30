import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import type { Panel } from '../model'
import type { Frame } from '../queries'
import { PANEL_BODIES } from './bodies'
import type { PanelProps } from './common'
import { labelsFit } from './numberLook'

// What the number panels draw for the keys a stored or imported panel holds.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const frame = (name: string, values: number[], more: Partial<Frame> = {}): Frame => ({ refId: 'A', name, labels: {}, times: values.map((_, i) => i + 1), values, ...more })
const draw = (panel: Panel, frames: Frame[]) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(PANEL_BODIES[panel.kind] as ComponentType<PanelProps>, {
  panel, title: 't', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 1,
})))
const thresholds = { mode: 'absolute' as const, steps: [{ value: null, color: 'state-ok' }, { value: 50, color: 'state-warn' }, { value: 80, color: 'state-crit' }] }
const fields = (mode?: string): Panel['fieldDefaults'] => ({ thresholds, min: 0, max: 100, ...(mode ? { color: { mode } } : {}) })
const all = (html: string, re: RegExp) => [...html.matchAll(re)].map((m) => m[1])

describe('gradient bands', () => {
  const bargauge = (mode?: string): Panel => ({ kind: 'bargauge', options: { displayMode: 'gradient' }, fieldDefaults: fields(mode) })
  const gauge = (mode?: string): Panel => ({ kind: 'gauge', options: { effects: { gradient: true } }, fieldDefaults: fields(mode) })

  it('paints a bar gauge and a gauge by the steps only where they are coloured by thresholds', () => {
    expect(draw(bargauge(), [frame('a', [90])])).toContain('linear-gradient')
    expect(draw(bargauge('fixed'), [frame('a', [90])])).not.toContain('linear-gradient')
    expect(all(draw(gauge(), [frame('a', [90])]), /data-testid="(gauge-arc)"/g)).toHaveLength(3)
    expect(all(draw(gauge('fixed'), [frame('a', [90])]), /data-testid="(gauge-arc)"/g)).toHaveLength(1)
  })
})

describe('stat and bar gauge colours and legend', () => {
  const stat = (colorMode: string): Panel => ({ kind: 'stat', options: { colorMode }, fieldDefaults: fields() })

  it('mixes 40% of the state colour into a solid background and 22% into a plain one', () => {
    expect(draw(stat('background_solid'), [frame('a', [90])])).toContain('var(--color-state-crit) 40%')
    expect(draw(stat('background'), [frame('a', [90])])).toContain('var(--color-state-crit) 22%')
  })

  it('colours a bar gauge value only in the value mode color', () => {
    const value = (valueMode?: string) => draw({ kind: 'bargauge', options: valueMode ? { valueMode } : {}, fieldDefaults: fields() }, [frame('a', [90])])
    expect(value('color')).toMatch(/<span class="font-mono text-fg-neutral" style="color:/)
    expect(value()).not.toMatch(/<span class="font-mono text-fg-neutral" style="color:/)
  })

  it('draws the legend as a table with the values and shares that are asked', () => {
    const html = draw({ kind: 'bargauge', options: { legend: { showLegend: true, displayMode: 'table', values: ['value', 'percent'] } }, fieldDefaults: fields() }, [frame('a', [75]), frame('b', [25])])
    expect(html).toContain('data-testid="bargauge-with-legend"')
    expect(html).toContain('75.0%')
    expect(html).toContain('25.0%')
  })
})

describe('bar chart', () => {
  const chart = (options: Record<string, unknown> = {}, custom?: Record<string, unknown>, more: Panel['fieldDefaults'] = {}): Panel => ({ kind: 'barchart', options, fieldDefaults: more, ...(custom ? { ext: { 'fieldConfig.defaults.custom': custom } } : {}) })
  const lengths = (html: string) => all(html, /data-percent="([\d.]+)"/g).map(Number)
  const tokens = (html: string) => all(html, /data-testid="barchart-bar" data-token="([^"]+)"/g)
  const log = { scaleDistribution: { type: 'log', log: 10 } }

  it('gives the smallest bar, and a single one, a length on a log axis and says the scale', () => {
    const three = draw(chart({}, log), [frame('a', [1]), frame('b', [10]), frame('c', [100])])
    for (const length of lengths(three)) expect(length).toBeGreaterThan(0)
    expect(lengths(draw(chart({}, log), [frame('a', [50])]))[0]).toBeGreaterThan(0)
    expect(three).toContain('log scale')
    expect(draw(chart(), [frame('a', [1])])).not.toContain('barchart-notes')
  })

  it('draws one colour a bar with gradientMode scheme and keeps its fill opacity', () => {
    const html = draw(chart({}, { gradientMode: 'scheme', fillOpacity: 80 }, fields('thresholds')), [frame('a', [90])])
    expect(html).not.toContain('linear-gradient')
    expect(html).toContain('var(--color-state-crit) 80%')
  })

  it('colours bars with the colour of the series colorByField names, by its colour mode', () => {
    const by = { xField: 'pod', colorByField: 'B' }
    const at = (name: string, pod: string, value: number, refId: string) => frame(name, [value], { refId, labels: { pod } })
    const bars = [at('x', 'web', 1, 'A'), at('y', 'api', 1, 'A')]
    const stepped = draw(chart(by, undefined, fields('thresholds')), [...bars, at('w', 'web', 90, 'B')])
    // both bars of web take the step of B's value; api has no series of B, so its bar keeps its own colour
    expect(tokens(stepped).filter((t) => t === 'state-crit')).toHaveLength(2)
    expect(tokens(stepped).filter((t) => t !== 'state-crit').length).toBeGreaterThan(0)
    const fixed = draw({ ...chart(by, undefined, fields()), overrides: [{ matcher: { kind: 'byRefId', value: 'B' }, set: { color: { mode: 'fixed', fixedColor: 'series-4' } } }] }, [...bars, at('w', 'web', 90, 'B')])
    expect(tokens(fixed)).toContain('series-4')
    expect(draw(chart({ xField: 'pod', colorByField: 'nope' }), bars)).toContain('colorByField')
  })

  it('rounds by the written radius and leaves the corners without one', () => {
    const html = (options: Record<string, unknown>) => draw(chart({ orientation: 'horizontal', ...options }), [frame('a', [5])])
    expect(html({ barRadius: 0.5 })).not.toContain('border-radius:0 4px 4px 0')
    expect(html({ barRadius: 0 })).toContain('border-radius:0 4px 4px 0')
  })

  it('has no axis title unless one is written', () => {
    expect(draw(chart(), [frame('a', [5])])).not.toContain('barchart-axis-title')
    expect(draw(chart({}, { axisLabel: 'ms' }), [frame('a', [5])])).toContain('barchart-axis-title')
  })

  it('writes values by width where the longest fits each x', () => {
    expect(labelsFit({ width: 600, height: 200 }, 20, 3, undefined, false)).toBe(true)
    expect(labelsFit({ width: 200, height: 200 }, 20, 3, undefined, false)).toBe(false)
    expect(labelsFit({ width: 600, height: 200 }, 20, 3, undefined, true)).toBe(false)
    expect(labelsFit(undefined, 1, 1, undefined, false)).toBe(false)
  })
})

describe('pie fields and the heatmap y axis', () => {
  it('keeps the series the field name or expression picks', () => {
    const html = draw({ kind: 'piechart', options: { reduceOptions: { fields: '/^a/' } } }, [frame('a1', [1]), frame('b1', [1])])
    expect(html).toContain('data-slices="1"')
  })

  it('puts the ticks right or away and writes the axis title', () => {
    const heat = (yAxis: Record<string, unknown>) => draw({ kind: 'heatmap', options: { yAxis } }, [frame('a', [1, 2, 3]), frame('b', [3, 2, 1])])
    expect(heat({})).toContain('relative text-right text-xs')
    expect(heat({ axisPlacement: 'right' })).toContain('relative text-left text-xs')
    expect(heat({ axisPlacement: 'hidden' })).not.toContain('heatmap-ticks')
    expect(heat({ axisLabel: 'seconds' })).toContain('heatmap-axis-title')
  })
})
