import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import { formatValue } from '@/utils/valueFormat'
import type { Panel } from '../model'
import type { PanelProps } from './common'
import StatPanel from './StatPanel'
import GaugePanel from './GaugePanel'
import BarGaugePanel from './BarGaugePanel'
import { isWideTile, percentChangeOf, usesWideLayout } from './statLayout'
import { arcPath, filledSegments, R, segmentArcs, shapeOf } from './gauge'
import { hiddenHover, spanStats, VALUES_DRAWN_MAX, VALUES_LIMIT_DEFAULT } from './valueOptions'

// What the stat, gauge and bar gauge panels draw from the options of this file's bundle: each is read inside the panel,
// so the panels are drawn to markup (react-dom/server) and the markup is read.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})
const qc = new QueryClient()
const draw = (Kind: ComponentType<PanelProps>, panel: Panel, frames: object[]) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(Kind, { panel, title: 'x', result: { frames, moreSeries: 0, logs: [], logsTruncated: false } as never, fromMs: 0, toMs: 1 })))))
const frame = (name: string, values: (number | null)[]) => ({ refId: 'A', name, labels: { pod: name }, times: values.map((_, i) => i + 1), values })
const count = (html: string, part: string) => html.split(part).length - 1
const mk = (kind: 'stat' | 'gauge' | 'bargauge', options: Record<string, unknown>, extra: Partial<Panel> = {}): Panel => ({ kind, queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], title: 'T', options, ...extra })
const stat = (options: Record<string, unknown>, extra: Partial<Panel> = {}) => mk('stat', options, extra)
const gauge = (options: Record<string, unknown>, extra: Partial<Panel> = {}) => mk('gauge', options, extra)
const bar = (options: Record<string, unknown>, extra: Partial<Panel> = {}) => mk('bargauge', options, extra)
const stepsOf = { thresholds: { mode: 'absolute' as const, steps: [{ color: 'state-ok' }, { value: 50, color: 'state-warn' }, { value: 80, color: 'state-crit' }] } }
const rowAttr = (html: string, name: string) => [...html.matchAll(new RegExp(`${name}="([^"]*)"`, 'g'))].map((m) => m[1])

describe('stat text mode hover', () => {
  const frames = [frame('alpha', [1, 7])]
  // a hover shows the title of the innermost element under the pointer, so every element of the tile that carries a title must carry the same one
  const titles = (html: string) => [...new Set(rowAttr(html, 'title'))]
  it('says the name on hover when only the value shows, over the number too', () => {
    const html = draw(StatPanel, stat({ textMode: 'value' }), frames)
    expect(html).toMatch(/data-testid="stat-value"[^>]*title="alpha"/)
    expect(html).toMatch(/data-testid="stat-number" title="alpha"/)
    expect(titles(html)).toEqual(['alpha'])
  })
  it('says the value on hover when only the name shows, and the name with it over the name, so a cut name reads whole', () => {
    const html = draw(StatPanel, stat({ textMode: 'name' }), frames)
    expect(html).toMatch(/data-testid="stat-value"[^>]*title="7"/)
    expect(html).toMatch(/title="alpha: 7" data-testid="stat-name"/)
    expect(count(html, 'data-testid="stat-number"')).toBe(0)
    expect(titles(html)).toEqual(['7', 'alpha: 7'])
  })
  it('keeps the name span of a stat showing both as its own name', () => {
    expect(draw(StatPanel, stat({ textMode: 'value_and_name' }), frames)).toMatch(/title="alpha" data-testid="stat-name"/)
  })
  it('says both on hover when neither shows', () => {
    const html = draw(StatPanel, stat({ textMode: 'none' }), frames)
    expect(titles(html)).toEqual(['alpha: 7'])
  })
  it('puts no hover on a tile that shows what it has', () => {
    const html = draw(StatPanel, stat({ textMode: 'value_and_name' }), frames)
    expect(html).not.toMatch(/data-testid="stat-value"[^>]*title=/)
    expect(titles(html)).toEqual(['alpha', '7'])
  })
  it('puts no hover on the tile in the auto mode, which leaves a single series name out on its own', () => {
    const html = draw(StatPanel, stat({}), frames)
    expect(html).not.toMatch(/data-testid="stat-value"[^>]*title=/)
    expect(titles(html)).toEqual(['7'])
  })
  it('gives the same rule for the pure parts', () => {
    expect(hiddenHover('n', 'v', true, true)).toBe('')
    expect(hiddenHover('n', 'v', false, true)).toBe('n')
    expect(hiddenHover('n', 'v', true, false)).toBe('v')
    expect(hiddenHover('n', 'v', false, false)).toBe('n: v')
  })
})

describe('value options of stat, gauge and bar gauge', () => {
  const one = [frame('a', [1, 2, 3, 4])]
  it('reduces a series to one tile unless All values is on', () => {
    expect(count(draw(StatPanel, stat({}), one), 'data-testid="stat-value"')).toBe(1)
    expect(count(draw(StatPanel, stat({ reduceOptions: { values: true } }), one), 'data-testid="stat-value"')).toBe(4)
  })
  it('stops All values at the limit, and at the most one panel draws', () => {
    expect(count(draw(StatPanel, stat({ reduceOptions: { values: true, limit: 2 } }), one), 'data-testid="stat-value"')).toBe(2)
    const many = [frame('a', Array.from({ length: VALUES_DRAWN_MAX + 50 }, (_, i) => i))]
    expect(count(draw(GaugePanel, gauge({ reduceOptions: { values: true, limit: 5000 } }), many), 'data-testid="gauge-value"')).toBe(VALUES_DRAWN_MAX)
  })
  it('limits All values to 25 unless the option says another number', () => {
    const forty = [frame('a', Array.from({ length: 40 }, (_, i) => i + 1))]
    expect(VALUES_LIMIT_DEFAULT).toBe(25)
    expect(count(draw(StatPanel, stat({ reduceOptions: { values: true } }), forty), 'data-testid="stat-value"')).toBe(25)
    expect(count(draw(GaugePanel, gauge({ reduceOptions: { values: true } }), forty), 'data-testid="gauge-value"')).toBe(25)
    expect(count(draw(BarGaugePanel, bar({ reduceOptions: { values: true } }), forty), 'data-testid="bargauge-row"')).toBe(25)
    expect(count(draw(StatPanel, stat({ reduceOptions: { values: true, limit: 30 } }), forty), 'data-testid="stat-value"')).toBe(30)
  })
  it('says how many of the values it drew, and says nothing where it drew them all', () => {
    const forty = [frame('a', Array.from({ length: 40 }, (_, i) => i + 1))]
    for (const [Kind, make] of [[StatPanel, stat], [GaugePanel, gauge], [BarGaugePanel, bar]] as const) {
      const cut = draw(Kind, make({ reduceOptions: { values: true } }), forty)
      expect(count(cut, 'data-testid="values-cut"')).toBe(1)
      expect(cut).toContain('Showing 25 of 40 values.')
      expect(count(draw(Kind, make({ reduceOptions: { values: true, limit: 40 } }), forty), 'data-testid="values-cut"')).toBe(0)
      expect(count(draw(Kind, make({}), forty), 'data-testid="values-cut"')).toBe(0)
    }
  })
  it('draws each point of a series as a bar of a bar gauge and as a gauge', () => {
    expect(count(draw(BarGaugePanel, bar({ reduceOptions: { values: true } }), one), 'data-testid="bargauge-row"')).toBe(4)
    expect(count(draw(GaugePanel, gauge({ reduceOptions: { values: true } }), one), 'data-testid="gauge-value"')).toBe(4)
  })
  it('keeps the series whose name the fields expression matches', () => {
    const two = [frame('alpha', [1]), frame('beta', [2])]
    expect(count(draw(StatPanel, stat({ reduceOptions: { fields: '/^al/' } }), two), 'data-testid="stat-value"')).toBe(1)
    expect(count(draw(StatPanel, stat({ reduceOptions: { fields: 'beta' } }), two), 'data-testid="stat-value"')).toBe(1)
    expect(count(draw(BarGaugePanel, bar({ reduceOptions: { fields: '/^al/' } }), two), 'data-testid="bargauge-row"')).toBe(1)
    expect(count(draw(StatPanel, stat({ reduceOptions: { fields: '' } }), two), 'data-testid="stat-value"')).toBe(2)
  })
})

describe('stat layout options', () => {
  const two = [frame('a', [1, 2]), frame('b', [3, 4])]
  it('puts the tiles in one row, one column, or as many as fit', () => {
    expect(draw(StatPanel, stat({ orientation: 'horizontal' }), two)).toContain('repeat(2, minmax(0, 1fr))')
    expect(draw(StatPanel, stat({ orientation: 'vertical' }), two)).toContain('grid-template-columns:minmax(0, 1fr)')
    expect(draw(StatPanel, stat({}), two)).toContain('repeat(auto-fit')
  })
  it('centres the name over the value when the text alignment is centre', () => {
    const f = [frame('a', [1, 2])]
    expect(draw(StatPanel, stat({ justifyMode: 'center', textMode: 'value_and_name' }), f)).toContain('text-center')
    expect(draw(StatPanel, stat({ textMode: 'value_and_name' }), f)).not.toContain('text-center')
  })
  it('calls a tile wide when it is three times wider than high', () => {
    expect(isWideTile({ width: 300, height: 100 })).toBe(true)
    expect(isWideTile({ width: 299, height: 100 })).toBe(false)
    expect(isWideTile({ width: 100, height: 0 })).toBe(false)
  })
  it('uses the wide layout with the text mode value and name only, and not when wideLayout is false', () => {
    expect(usesWideLayout(undefined, 'value_and_name')).toBe(true)
    expect(usesWideLayout(true, 'value_and_name')).toBe(true)
    expect(usesWideLayout(false, 'value_and_name')).toBe(false)
    for (const mode of ['auto', 'value', 'name', 'none']) expect(usesWideLayout(true, mode)).toBe(false)
  })
  it('stands the value at the left of several tiles in the auto alignment, in the middle when centred or alone', () => {
    const seriesTwo = [frame('a', [1, 2]), frame('b', [3, 4])]
    expect(count(draw(StatPanel, stat({}), seriesTwo), 'justify-start')).toBe(2)
    expect(count(draw(StatPanel, stat({}), seriesTwo), 'justify-center')).toBe(0)
    expect(count(draw(StatPanel, stat({ justifyMode: 'center' }), seriesTwo), 'justify-center')).toBe(2)
    expect(count(draw(StatPanel, stat({}), [frame('a', [1, 2])]), 'justify-center')).toBe(1)
    expect(count(draw(StatPanel, stat({}), [frame('a', [1, 2])]), 'justify-start')).toBe(0)
  })
})

describe('stat percent change', () => {
  it('works out the change from the first to the last real value', () => {
    expect(percentChangeOf([10, null, 15])).toBe(50)
    expect(percentChangeOf([20, 10])).toBe(-50)
    expect(percentChangeOf([5])).toBeNull()
    expect(percentChangeOf([null, null])).toBeNull()
  })
  it('measures the change over the size of the first value, so a fall from a negative value is a rise', () => {
    expect(percentChangeOf([-10, -5])).toBe(50)
    expect(percentChangeOf([-10, -15])).toBe(-50)
  })
  it('reads a first value of 0 as plus or minus 100 percent, and two zeros as no change', () => {
    expect(percentChangeOf([0, 5])).toBe(100)
    expect(percentChangeOf([0, -5])).toBe(-100)
    expect(percentChangeOf([0, 0])).toBe(0)
    const flat = draw(StatPanel, stat({ showPercentChange: true }), [frame('a', [0, 0])])
    expect(flat).toContain('0.0%')
    expect(rowAttr(flat, 'data-direction')).toEqual(['flat'])
    expect(draw(StatPanel, stat({ showPercentChange: true }), [frame('a', [0, 3])])).toContain('+100.0%')
  })
  it('turns the change off with the option and draws none for a text answer or one point', () => {
    expect(count(draw(StatPanel, stat({ showPercentChange: false }), [frame('a', [10, 15])]), 'data-testid="stat-change"')).toBe(0)
    expect(count(draw(StatPanel, stat({ showPercentChange: true }), [frame('a', [10])]), 'data-testid="stat-change"')).toBe(0)
  })
  it('writes it only when the option is on', () => {
    const f = [frame('a', [10, 15])]
    expect(count(draw(StatPanel, stat({}), f), 'data-testid="stat-change"')).toBe(0)
    const html = draw(StatPanel, stat({ showPercentChange: true }), f)
    expect(html).toContain('+50.0%')
    expect(rowAttr(html, 'data-direction')).toEqual(['up'])
  })
  it('colours a rise ok and a fall critical, the other way round when inverted, and by the value in same_as_value', () => {
    const up = [frame('a', [10, 15])]
    const down = [frame('a', [15, 10])]
    const tokenOf = (mode: string, f: object[]) => rowAttr(draw(StatPanel, stat({ showPercentChange: true, percentChangeColorMode: mode }), f), 'data-token')
    expect(tokenOf('standard', up)[1]).toBe('state-ok')
    expect(tokenOf('standard', down)[1]).toBe('state-crit')
    expect(tokenOf('inverted', up)[1]).toBe('state-crit')
    expect(tokenOf('inverted', down)[1]).toBe('state-ok')
    expect(tokenOf('same_as_value', up)[1]).toBe(tokenOf('same_as_value', up)[0])
  })
})

describe('gauge options', () => {
  const f = [frame('a', [20, 40])]
  it('cuts the filled arc into the segments asked for', () => {
    expect(count(draw(GaugePanel, gauge({}), f), 'data-testid="gauge-arc"')).toBe(1)
    expect(count(draw(GaugePanel, gauge({ segmentCount: 5, segmentSpacing: 0.2 }), f), 'data-testid="gauge-arc"')).toBeGreaterThan(1)
    expect(segmentArcs(-120, 120, 4, 0.5)).toHaveLength(4)
    expect(segmentArcs(-120, 120, 4, 0.5)[0]).toEqual([-120 + 15, -120 + 60 - 15])
  })
  it('fills every segment the value reaches whole, on the track\'s own cells', () => {
    const ring = shapeOf(undefined)
    const cells = segmentArcs(ring.from, ring.to, 10, 0.1).map(([a, b]) => arcPath(a, b, R, ring.cy))
    const filled = (v: number) => [...draw(GaugePanel, gauge({ segmentCount: 10 }, { fieldDefaults: { min: 0, max: 100 } }), [frame('a', [v])]).matchAll(/<path d="([^"]*)"[^>]*data-testid="gauge-arc"/g)].map((m) => m[1])
    // 30 % ends on the third cell's edge: three cells, each whole
    expect(filled(30)).toEqual(cells.slice(0, 3))
    // 35 % is inside the fourth cell, which is drawn whole
    expect(filled(35)).toEqual(cells.slice(0, 4))
    expect(filled(100)).toEqual(cells)
    expect(filledSegments(-120, 120, 10, 0.1, -120, -48)).toHaveLength(3)
    expect(filledSegments(-120, 120, 10, 0.1, -120, -47)).toHaveLength(4)
    expect(filledSegments(-120, 120, 10, 0.1, -48, -48)).toEqual([])
  })
  it('ends the arc flat or rounded', () => {
    expect(draw(GaugePanel, gauge({}), f)).toContain('stroke-linecap="round"')
    const flat = draw(GaugePanel, gauge({ barShape: 'flat' }), f)
    expect(flat).toContain('stroke-linecap="butt"')
    expect(flat).not.toContain('stroke-linecap="round"')
  })
  it('draws an endpoint point only when asked', () => {
    expect(count(draw(GaugePanel, gauge({}), f), 'gauge-endpoint')).toBe(0)
    expect(count(draw(GaugePanel, gauge({ endpointMarker: 'point' }), f), 'gauge-endpoint')).toBe(1)
  })
  it('draws the endpoint point on a rounded arc only, not on a flat or a segmented one', () => {
    expect(count(draw(GaugePanel, gauge({ endpointMarker: 'point', barShape: 'rounded' }), f), 'gauge-endpoint')).toBe(1)
    expect(count(draw(GaugePanel, gauge({ endpointMarker: 'point', barShape: 'flat' }), f), 'gauge-endpoint')).toBe(0)
    expect(count(draw(GaugePanel, gauge({ endpointMarker: 'point', segmentCount: 5 }), f), 'gauge-endpoint')).toBe(0)
  })
  it('writes the neutral value as a label beside the threshold labels when the labels are on', () => {
    const panel = { fieldDefaults: { min: 0, max: 100, ...stepsOf } }
    const html = draw(GaugePanel, gauge({ showThresholdLabels: true, neutral: 50 }, panel), f)
    expect(count(html, 'gauge-threshold-label')).toBe(3)
    expect(count(draw(GaugePanel, gauge({ showThresholdLabels: false, neutral: 50 }, panel), f), 'gauge-threshold-label')).toBe(0)
    expect(count(draw(GaugePanel, gauge({ showThresholdLabels: true }, panel), f), 'gauge-threshold-label')).toBe(2)
  })
  it('fills from the neutral value to the value, and the other way round below it', () => {
    const fill = (o: Record<string, unknown>, v: number) => [...draw(GaugePanel, gauge(o, { fieldDefaults: { min: 0, max: 100 } }), [frame('a', [v])]).matchAll(/<path d="([^"]*)"[^>]*data-testid="gauge-arc"/g)].map((m) => m[1])
    const d = (o: Record<string, unknown>) => fill(o, 30)
    const plain = d({})
    const neutral = d({ neutral: 50 })
    expect(plain).toHaveLength(1)
    expect(neutral).toHaveLength(1)
    expect(neutral[0]).not.toBe(plain[0])
    // 30 below a neutral 50 fills the span between them: the same path as 50 below a neutral 30
    const swapped = fill({ neutral: 30 }, 50)
    expect(swapped[0]).toBe(neutral[0])
  })
  it('writes the value, the name, both or none as the text mode says, with a hover for what is left out', () => {
    const f2 = [frame('a', [20]), frame('b', [40])]
    const auto = draw(GaugePanel, gauge({}), f2)
    expect(count(auto, 'data-testid="gauge-text"')).toBe(2)
    expect(count(auto, 'data-testid="gauge-name"')).toBe(2)
    const one = draw(GaugePanel, gauge({}), [frame('a', [20])])
    expect(count(one, 'data-testid="gauge-name"')).toBe(0)
    const name = draw(GaugePanel, gauge({ textMode: 'name' }), [frame('a', [20])])
    expect(count(name, 'data-testid="gauge-text"')).toBe(0)
    expect(count(name, 'data-testid="gauge-name"')).toBe(1)
    expect(name).toMatch(/data-testid="gauge-value"[^>]*title="20"/)
    // the name span says the value too, so a name cut short reads whole and the value is not lost under it
    expect(name).toMatch(/title="a: 20" data-testid="gauge-name"/)
    expect([...new Set(rowAttr(name, 'title'))]).toEqual(['20', 'a: 20'])
    expect(draw(GaugePanel, gauge({ textMode: 'value_and_name' }), [frame('a', [20])])).toMatch(/title="a" data-testid="gauge-name"/)
    const none = draw(GaugePanel, gauge({ textMode: 'none' }), [frame('a', [20])])
    expect(count(none, 'data-testid="gauge-text"') + count(none, 'data-testid="gauge-name"')).toBe(0)
    expect(none).toMatch(/data-testid="gauge-value"[^>]*title="a: 20"/)
    expect(count(draw(GaugePanel, gauge({ textMode: 'value_and_name' }), [frame('a', [20])]), 'data-testid="gauge-name"')).toBe(1)
  })
  it('draws the series behind the gauge unless the sparkline is off', () => {
    const series = [frame('a', [1, 5, 3, 9])]
    expect(count(draw(GaugePanel, gauge({}), series), 'data-testid="stat-sparkline"')).toBe(1)
    expect(count(draw(GaugePanel, gauge({ sparkline: false }), series), 'data-testid="stat-sparkline"')).toBe(0)
  })
  it('writes the threshold values as labels only when asked', () => {
    const panel = { fieldDefaults: { min: 0, max: 100, ...stepsOf } }
    expect(count(draw(GaugePanel, gauge({}, panel), f), 'gauge-threshold-label')).toBe(0)
    expect(count(draw(GaugePanel, gauge({ showThresholdLabels: true }, panel), f), 'gauge-threshold-label')).toBe(2)
  })
  it('lays the gauges as the gauge docs say: Horizontal top to bottom, Vertical left to right, and the manual size of each', () => {
    const f2 = [frame('a', [20]), frame('b', [40])]
    expect(draw(GaugePanel, gauge({ orientation: 'horizontal' }), f2)).toContain('grid-template-columns:minmax(0, 1fr)')
    expect(draw(GaugePanel, gauge({ orientation: 'vertical' }), f2)).toContain('repeat(2, minmax(0px, 1fr))')
    expect(draw(GaugePanel, gauge({ orientation: 'vertical', sizing: 'manual', minVizWidth: 90, minVizHeight: 110 }), f2)).toContain('repeat(2, minmax(90px, 1fr))')
    const stacked = draw(GaugePanel, gauge({ orientation: 'horizontal', sizing: 'manual', minVizWidth: 90, minVizHeight: 110 }), f2)
    expect(stacked).toContain('min-height:110px')
    expect(stacked).not.toContain('90px')
    // with the orientation on auto the manual sizes are not read
    const auto = draw(GaugePanel, gauge({ sizing: 'manual', minVizWidth: 90, minVizHeight: 110 }), f2)
    expect(auto).not.toContain('min-height')
    expect(auto).toContain('min(120px')
  })
})

describe('bar gauge options', () => {
  const f = [frame('alpha', [20]), frame('beta', [40])]
  it('draws the unfilled track unless showUnfilled is off', () => {
    expect(draw(BarGaugePanel, bar({}), f)).toContain('bg-bg-neutral-weak')
    const off = draw(BarGaugePanel, bar({ showUnfilled: false }), f)
    expect(off).not.toContain('bg-bg-neutral-weak')
    expect(off).toContain('bg-transparent')
  })
  it('hides the value text for value display Hidden and says it on hover', () => {
    expect(draw(BarGaugePanel, bar({}), f)).toContain('font-mono')
    const hidden = draw(BarGaugePanel, bar({ valueMode: 'hidden' }), f)
    expect(hidden).not.toContain('font-mono')
    expect(hidden).toMatch(/data-testid="bargauge-row"[^>]*title="20"/)
    for (const mode of ['color', 'text']) expect(draw(BarGaugePanel, bar({ valueMode: mode }), f)).toContain('font-mono')
  })
  it('places the name at the left, on top, or not at all', () => {
    const left = draw(BarGaugePanel, bar({}), f)
    expect(left).toContain('grid-cols-[minmax(0,45%)_minmax(1rem,1fr)_auto]')
    const top = draw(BarGaugePanel, bar({ namePlacement: 'top' }), f)
    expect(top).toContain('col-span-2')
    expect(top).not.toContain('grid-cols-[minmax(0,45%)')
    const hidden = draw(BarGaugePanel, bar({ namePlacement: 'hidden' }), f)
    expect(hidden).not.toContain('text-fg-neutral-muted')
    expect(hidden).toMatch(/data-testid="bargauge-row"[^>]*title="alpha"/)
  })
  it('writes the value, the name, both or none as the text mode says, saying the rest on hover over the innermost element too', () => {
    const titles = (html: string) => [...new Set(rowAttr(html, 'title'))]
    const one = [frame('alpha', [20])]
    const value = draw(BarGaugePanel, bar({ textMode: 'value' }), one)
    expect(value).toContain('font-mono')
    expect(value).not.toContain('text-fg-neutral-muted')
    expect(titles(value)).toEqual(['alpha'])
    const name = draw(BarGaugePanel, bar({ textMode: 'name' }), one)
    expect(name).not.toContain('font-mono')
    expect(name).toContain('text-fg-neutral-muted')
    expect(titles(name)).toEqual(['20', 'alpha: 20'])
    const none = draw(BarGaugePanel, bar({ textMode: 'none' }), one)
    expect(none).not.toContain('font-mono')
    expect(none).not.toContain('text-fg-neutral-muted')
    expect(titles(none)).toEqual(['alpha: 20'])
    const both = draw(BarGaugePanel, bar({ textMode: 'value_and_name' }), one)
    expect(both).toContain('font-mono')
    expect(both).toContain('text-fg-neutral-muted')
    expect(draw(BarGaugePanel, bar({}), one)).toContain('text-fg-neutral-muted')
    // Text mode goes with Value display: a value hidden there stays hidden under value_and_name
    expect(draw(BarGaugePanel, bar({ textMode: 'value_and_name', valueMode: 'hidden' }), one)).not.toContain('font-mono')
  })
  it('stands the bars side by side when the orientation is vertical, filling from the bottom', () => {
    const html = draw(BarGaugePanel, bar({ orientation: 'vertical' }), f)
    expect(html).toContain('flex-row items-stretch')
    expect(html).toContain('bottom-0 left-0')
    expect(html).toContain('height:')
    expect(draw(BarGaugePanel, bar({}), f)).toContain('flex-col justify-center')
  })
  it('limits the height of a bar by the manual sizing', () => {
    expect(draw(BarGaugePanel, bar({ sizing: 'manual', minVizHeight: 20, maxVizHeight: 120 }), f)).toContain('max-height:120px')
    expect(draw(BarGaugePanel, bar({}), f)).toContain('max-h-10')
    expect(draw(BarGaugePanel, bar({}), f)).not.toContain('max-height')
  })
  it('lists the series in a legend only when the legend is on, below or to the right', () => {
    expect(count(draw(BarGaugePanel, bar({}), f), 'data-testid="bargauge-legend"')).toBe(0)
    expect(count(draw(BarGaugePanel, bar({ legend: { showLegend: false } }), f), 'data-testid="bargauge-legend"')).toBe(0)
    const on = draw(BarGaugePanel, bar({ legend: { showLegend: true } }), f)
    expect(count(on, 'data-testid="bargauge-legend-row"')).toBe(2)
    expect(on).toContain('gap-2 flex-col')
    expect(draw(BarGaugePanel, bar({ legend: { showLegend: true, placement: 'right' } }), f)).toContain('gap-2 flex-row')
  })
})

describe('the default range and decimals', () => {
  // the standard options docs: "the calculated Min and Max are based on the minimum and maximum of all series and fields"
  it('measures a bar gauge over the smallest to the largest value of all its series when no min or max is set', () => {
    const html = draw(BarGaugePanel, bar({}), [frame('a', [20]), frame('b', [40])])
    expect(rowAttr(html, 'data-percent')).toEqual(['0.0', '100.0'])
  })
  it('measures a gauge over all its series, not each one alone', () => {
    const html = draw(GaugePanel, gauge({}), [frame('a', [10, 20]), frame('b', [10, 40])])
    expect(html).toContain('33% of the scale 10 to 40.')
    expect(html).toContain('100% of the scale 10 to 40.')
  })
  it('lets the min and max a field names come first, each alone', () => {
    const html = draw(BarGaugePanel, bar({}, { fieldDefaults: { min: 0 } }), [frame('a', [20]), frame('b', [40])])
    expect(rowAttr(html, 'data-percent')).toEqual(['50.0', '100.0'])
    const both = draw(BarGaugePanel, bar({}, { fieldDefaults: { min: 0, max: 100 } }), [frame('a', [20]), frame('b', [40])])
    expect(rowAttr(both, 'data-percent')).toEqual(['20.0', '40.0'])
  })
  it('measures a stat\'s state over all its series too: a percentage threshold reads the range of every series', () => {
    const percentage = { thresholds: { mode: 'percentage' as const, steps: [{ color: 'state-ok' }, { value: 50, color: 'state-warn' }] } }
    const html = draw(StatPanel, stat({ graphMode: 'none' }, { fieldDefaults: percentage }), [frame('a', [10]), frame('b', [40])])
    // over 10 to 40 the value 10 is 0 % (ok) and 40 is 100 % (warn); each series alone from 0 would call both 100 %
    expect(rowAttr(html, 'data-token')).toEqual(['state-ok', 'state-warn'])
    const named = draw(StatPanel, stat({ graphMode: 'none' }, { fieldDefaults: { ...percentage, min: 0, max: 100 } }), [frame('a', [10]), frame('b', [40])])
    expect(rowAttr(named, 'data-token')).toEqual(['state-ok', 'state-ok'])
  })
  it('spans the scale of a single negative value from it to 0, as a positive one spans 0 to it', () => {
    expect(draw(GaugePanel, gauge({}), [frame('a', [20])])).toContain('100% of the scale 0 to 20.')
    expect(draw(GaugePanel, gauge({}), [frame('a', [-5])])).toContain('100% of the scale -5 to 0.')
    expect(draw(GaugePanel, gauge({}), [frame('a', [0])])).toContain('of the scale 0 to 1.')
  })
  it('fills a scale that ends at 0 or below from its 0 end: a lone negative value is a full bar, as a lone positive one is', () => {
    const percents = (html: string) => rowAttr(html, 'data-percent')
    expect(percents(draw(BarGaugePanel, bar({}), [frame('a', [-5])]))).toEqual(['100.0'])
    expect(percents(draw(BarGaugePanel, bar({}), [frame('a', [5])]))).toEqual(['100.0'])
    // several values, all negative: the one nearest 0 is the least filled, and the bars grow from the 0 end
    const several = draw(BarGaugePanel, bar({}), [frame('a', [-10]), frame('b', [-4]), frame('c', [-7])])
    expect(percents(several)).toEqual(['100.0', '0.0', '50.0'])
    expect(count(several, 'right-0 top-0')).toBe(3)
    expect(count(draw(BarGaugePanel, bar({}), [frame('a', [10]), frame('b', [4])]), 'left-0 top-0')).toBe(2)
    expect(count(draw(BarGaugePanel, bar({ orientation: 'vertical' }), [frame('a', [-10]), frame('b', [-4])]), 'left-0 top-0')).toBe(2)
  })
  it('puts the endpoint point on the filled end of a scale filled from 0, and none on an empty arc', () => {
    const lis = (series: object[]) => draw(GaugePanel, gauge({ endpointMarker: 'point' }), series).split('data-testid="gauge-value"')
    const negative = lis([frame('a', [-5]), frame('b', [0])])
    expect(negative[1]).toContain('gauge-endpoint')
    expect(negative[2]).not.toContain('gauge-endpoint')
    const positive = lis([frame('a', [5]), frame('b', [0])])
    expect(positive[1]).toContain('gauge-endpoint')
    expect(positive[2]).not.toContain('gauge-endpoint')
  })
  it('says the fill of a bar in its hidden summary the way the bar is filled', () => {
    const html = draw(BarGaugePanel, bar({}), [frame('a', [-10]), frame('b', [-4]), frame('c', [-7])])
    // each row says its own fill: the mirrored value, not the value as it stands on the scale
    const says = [...html.matchAll(/data-testid="bargauge-summary">(\d+)% of the scale -10 to -4\./g)].map((m) => m[1])
    expect(says).toEqual(['100', '0', '50'])
  })
  it('reads the points of the series once for a whole panel, not once for each tile', () => {
    const many = Array.from({ length: 30 }, (_, i) => frame(`s${i}`, [i, i + 1, i + 2]))
    for (const [Kind, make] of [[StatPanel, stat], [GaugePanel, gauge], [BarGaugePanel, bar]] as const) {
      const before = spanStats.computed
      draw(Kind, make({}), many)
      expect(spanStats.computed - before).toBe(1)
    }
  })
  it('leaves a scale across 0 and a positive scale as they are', () => {
    expect(rowAttr(draw(BarGaugePanel, bar({}), [frame('a', [-5]), frame('b', [5])]), 'data-percent')).toEqual(['0.0', '100.0'])
    expect(rowAttr(draw(BarGaugePanel, bar({}), [frame('a', [20]), frame('b', [40])]), 'data-percent')).toEqual(['0.0', '100.0'])
    expect(count(draw(BarGaugePanel, bar({}), [frame('a', [-5]), frame('b', [5])]), 'right-0 top-0')).toBe(0)
  })
  it('fills a gauge from the 0 end of such a scale and says the fill in its summary', () => {
    const arcs = (v: number) => [...draw(GaugePanel, gauge({}), [frame('a', [v])]).matchAll(/<path d="([^"]*)"[^>]*data-testid="gauge-arc"/g)].map((m) => m[1])
    // -5 over -5 to 0 draws the same full arc as 5 over 0 to 5
    expect(arcs(-5)).toHaveLength(1)
    expect(arcs(-5)).toEqual(arcs(5))
    const html = draw(GaugePanel, gauge({}), [frame('a', [-10]), frame('b', [-4])])
    expect(html).toContain('100% of the scale -10 to -4.')
    expect(html).toContain('0% of the scale -10 to -4.')
    expect(count(html, 'data-testid="gauge-arc"')).toBe(1)
    expect(draw(GaugePanel, gauge({}), [frame('a', [-5]), frame('b', [5])])).toContain('0% of the scale -5 to 5.')
  })
  it('starts the scale of a single value at 0 so the bar is not drawn empty', () => {
    expect(rowAttr(draw(BarGaugePanel, bar({}), [frame('a', [20])]), 'data-percent')).toEqual(['100.0'])
  })
  it('takes 0 to 100 for percent and 0 to 1 for percentunit', () => {
    expect(rowAttr(draw(BarGaugePanel, bar({}, { fieldDefaults: { unit: 'percent' } }), [frame('a', [25])]), 'data-percent')).toEqual(['25.0'])
    expect(rowAttr(draw(BarGaugePanel, bar({}, { fieldDefaults: { unit: 'percentunit' } }), [frame('a', [0.25])]), 'data-percent')).toEqual(['25.0'])
  })
  it('writes an automatic number of decimals from the size of the value', () => {
    expect([formatValue(1 / 3).text, formatValue(1234.5678).text, formatValue(0.000123).text, formatValue(12).text]).toEqual(['0.333', '1235', '0.000123', '12'])
  })
  // the standard options docs: "1.1234 displays as 1.12 and 100.456 displays as 100"
  it('writes the numbers of the docs\' own example with two decimals and none', () => {
    expect([formatValue(1.1234).text, formatValue(100.456).text]).toEqual(['1.12', '100'])
  })
})
