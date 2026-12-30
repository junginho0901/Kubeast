import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '../strings'
import { takesMarks, type AnnotationMark } from '../annotations'
import { KIND_OPTIONS } from '../edit/panel/optionSpecs'
import { OPTION_DEFS, rawIn, withOption } from '../edit/panel/optionTable'
import { applyPanelForm, panelForm, type PanelForm } from '../edit/draft'
import type { Panel } from '../model'
import type { Frame } from '../queries'
import { PANEL_BODIES } from './bodies'
import type { PanelProps } from './common'
import { logTicks, niceTicks } from './plotMath'
import { xySeries } from './xy'

// What the trend, XY chart, candlestick and histogram panels draw for the axes and marks switches and the options beside them.

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const frame = (name: string, values: number[], more: Partial<Frame> = {}): Frame => ({ refId: 'A', name, labels: {}, times: values.map((_, i) => i + 1), values, ...more })
const draw = (panel: Panel, frames: Frame[], annotations?: AnnotationMark[]) => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(PANEL_BODIES[panel.kind] as ComponentType<PanelProps>, {
  panel, title: 't', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 10_000, ...(annotations ? { annotations } : {}),
})))
const count = (html: string, text: string) => html.split(text).length - 1
const axesOn = { 'kubeast.draw': { axes: true } }
const roles = () => [frame('open', [1, 5]), frame('high', [4, 9], { refId: 'B' }), frame('low', [0, 4], { refId: 'C' }), frame('close', [3, 6], { refId: 'D' })]
const two = () => [frame('a', [1, 2, 3]), frame('b', [3, 2, 1], { refId: 'B' })]

describe('ticks', () => {
  it('steps by round values, whole ones for counts, and by the powers of a log scale', () => {
    expect(niceTicks(0, 100)).toEqual([0, 20, 40, 60, 80, 100])
    expect(niceTicks(0, 3, 5, true)).toEqual([0, 1, 2, 3])
    expect(logTicks(1, 1000, 10)).toEqual([1, 10, 100, 1000])
    expect(logTicks(2, 5, 10)).toEqual([2, 5])
  })

  it('draws them only with the axes switch, on all four kinds', () => {
    for (const [kind, frames] of [['trend', two()], ['xychart', two()], ['candlestick', roles()], ['histogram', [frame('a', [1, 2, 3, 4])]]] as const) {
      expect(draw({ kind }, [...frames])).not.toContain('data-testid="xy-ticks"')
      expect(draw({ kind, options: axesOn }, [...frames])).toContain('data-testid="xy-ticks"')
    }
  })

  it('writes the axis title of custom.axisLabel with the switch only', () => {
    const ext = { 'fieldConfig.defaults.custom': { axisLabel: 'requests' } }
    for (const kind of ['xychart', 'candlestick', 'histogram'] as const) {
      const frames = kind === 'candlestick' ? roles() : two()
      expect(draw({ kind, ext }, frames)).not.toContain('requests')
      expect(draw({ kind, ext, options: axesOn }, frames)).toContain('requests')
    }
  })
})

describe('histogram', () => {
  const frames = () => [frame('small', [1, 1, 2]), frame('large', [1, 1, 1, 1], { refId: 'B' })]

  it('outlines its bars by custom.lineWidth, and not without it', () => {
    expect(draw({ kind: 'histogram' }, frames())).not.toContain('non-scaling-stroke')
    expect(draw({ kind: 'histogram', ext: { 'fieldConfig.defaults.custom': { lineWidth: 3 } } }, frames())).toContain('stroke-width="3"')
  })

  it('orders the lines of an all tooltip by tooltip.sort', () => {
    const title = (sort: string) => /<title>([^<]*small[^<]*large[^<]*|[^<]*large[^<]*small[^<]*)<\/title>/.exec(draw({ kind: 'histogram', options: { tooltip: { mode: 'multi', sort } } }, frames()))?.[1] ?? ''
    expect(title('desc').indexOf('large')).toBeLessThan(title('desc').indexOf('small'))
    expect(title('asc').indexOf('small')).toBeLessThan(title('asc').indexOf('large'))
  })
})

describe('candlestick', () => {
  const average = () => frame('average', [2, 6], { refId: 'E' })

  it('draws the series that make no candle only with includeAllFields, ten of them at most', () => {
    expect(draw({ kind: 'candlestick' }, [...roles(), average()])).not.toContain('candle-extra-line')
    expect(count(draw({ kind: 'candlestick', options: { includeAllFields: true } }, [...roles(), average()]), 'data-testid="candle-extra-line"')).toBe(1)
    const many = Array.from({ length: 30 }, (_, i) => frame(`line${i}`, [2, 6], { refId: `L${i}` }))
    const html = draw({ kind: 'candlestick', options: { includeAllFields: true } }, [...roles(), ...many])
    expect(count(html, 'data-testid="candle-extra-line"')).toBe(10)
    expect(html).toContain('10 of 30 other series are drawn.')
  })

  it('reads the lines in an all tooltip and nothing in a hidden one', () => {
    const titled = (mode: string) => draw({ kind: 'candlestick', options: { includeAllFields: true, tooltip: { mode } } }, [...roles(), average()])
    expect(titled('multi')).toContain('average: 2')
    expect(titled('single')).not.toContain('average: 2')
    expect(titled('none')).not.toContain('<title>')
  })

  it('draws the marks only with the marks switch', () => {
    const marks: AnnotationMark[] = [{ t: 2, kind: 'rollout', text: 'web rolled out' }]
    expect(draw({ kind: 'candlestick' }, roles(), marks)).not.toContain('candle-mark')
    expect(draw({ kind: 'candlestick', options: { 'kubeast.draw': { marks: true } } }, roles(), marks)).toContain('web rolled out')
  })

  it('asks for marks only with the switch', () => {
    expect(takesMarks({ kind: 'timeseries' })).toBe(true)
    expect(takesMarks({ kind: 'candlestick' })).toBe(false)
    expect(takesMarks({ kind: 'candlestick', options: { 'kubeast.draw': { marks: true } } })).toBe(true)
    expect(takesMarks({ kind: 'trend', options: { 'kubeast.draw': { marks: true } } })).toBe(false)
  })
})

describe('XY chart series', () => {
  const by = (name: string) => ({ matcher: { id: 'byName', options: name } })
  const fields = () => [frame('x', [1, 2, 3]), frame('y', [3, 2, 1], { refId: 'B' }), frame('z', [10, 20, 30], { refId: 'C' })]
  const xy = (series: object, more: Partial<Panel> = {}, mapping = 'manual'): Panel => ({ kind: 'xychart', options: { mapping, series: [series] }, ...more })
  const points = (html: string) => count(html, 'data-testid="xychart-series"')

  it('draws the y a manual series names, and every other series when the mapping is automatic', () => {
    expect(points(draw(xy({ x: by('x'), y: by('z') }), fields()))).toBe(1)
    expect(points(draw(xy({ x: by('x'), y: by('z') }, {}, 'auto'), fields()))).toBe(2)
    expect(draw(xy({ x: by('x'), y: by('z'), name: { fixed: 'load' } }), fields())).toContain('load')
  })

  it('draws the shape the editor writes as it draws the x alone', () => {
    const written = xy({ x: by('x'), frame: { matcher: { id: 'byIndex', options: 0 } }, y: { matcher: { id: 'byType', options: 'number' } } })
    expect(draw(written, fields())).toBe(draw(xy({ x: by('x') }), fields()))
  })

  it('sizes points by the size series and colours them by the colour series', () => {
    const sized = draw(xy({ x: by('x'), y: by('y'), size: by('z') }), fields())
    expect(sized).toContain('stroke-width="3"')
    expect(sized).toContain('stroke-width="16"')
    const coloured = draw(xy({ x: by('x'), y: by('y'), color: by('z') }, { fieldDefaults: { color: { mode: 'thresholds' }, thresholds: { mode: 'absolute', steps: [{ value: null, color: 'state-ok' }, { value: 25, color: 'state-crit' }] } } }), fields())
    expect(coloured).toContain('var(--color-state-ok)')
    expect(coloured).toContain('var(--color-state-crit)')
  })
})

describe('XY editor', () => {
  const spec = (id: string) => KIND_OPTIONS.xychart.find((s) => s.id === id) as { get: (o: Record<string, unknown>) => string; set: (o: Record<string, unknown>, v: string) => Record<string, unknown> }

  it('writes and takes away a size series beside the frame and y Grafana needs', () => {
    const written = spec('sizeField').set({}, 'z')
    expect(spec('sizeField').get(written)).toBe('z')
    expect(written.mapping).toBe('manual')
    expect(spec('sizeField').set(written, '')).toEqual({})
    // taking x away keeps the frame and y while a size is left
    const both = spec('sizeField').set(spec('xField').set({}, 'x'), 'z')
    expect((spec('xField').set(both, '').series as { y?: unknown }[])[0].y).toBeDefined()
  })

  it('shows and writes a point size Grafana keeps under fixed', () => {
    const def = OPTION_DEFS.find((d) => d.id === 'xy.pointSize')!
    const form = { custom: { pointSize: { fixed: 5, max: 20 } } } as unknown as PanelForm
    expect(rawIn(form, def)).toBe(5)
    expect(withOption(form, def, 8)).toEqual({ custom: { pointSize: { fixed: 8, max: 20 } } })
  })
})

describe('XY chart manual series that name what the answer calls otherwise', () => {
  const by = (name: string) => ({ matcher: { id: 'byName', options: name } })
  const xy = (x: string, y: string): Panel => ({ kind: 'xychart', options: { mapping: 'manual', series: [{ x: by(x), y: by(y) }] } })
  const drawn = (panel: Panel, frames: Frame[]) => xySeries(panel, frames).series.map((s) => s.name)
  const queries = () => [frame('first', [1, 2, 3]), frame('second', [3, 2, 1], { refId: 'B' })]
  const many = () => [frame('load', [1, 2, 3]), frame('cpu-1', [3, 2, 1]), frame('cpu-2', [2, 2, 2])]

  it('reads "Value #<letter>" as the query of that letter', () => {
    const pairs = xySeries(xy('Value #A', 'Value #B'), queries())
    expect(pairs.series.map((s) => s.name)).toEqual(['second'])
    expect(pairs.xName).toBe('first')
    expect(pairs.xMissing).toBeUndefined()
  })

  it('draws every series a y names, the x left out', () => {
    expect(drawn(xy('load', 'A'), many())).toEqual(['cpu-1', 'cpu-2'])
  })

  it('draws the other series and says so where a y names none', () => {
    const pairs = xySeries(xy('first', 'gone'), queries())
    expect(pairs.series.map((s) => s.name)).toEqual(['second'])
    expect(pairs.yMissing).toBe('gone')
    expect(draw(xy('first', 'gone'), queries())).toContain('data-testid="xy-y-missing"')
  })

  const clusters = () => [['c1', ['load', 'cpu-1', 'cpu-2']], ['c2', ['load', 'cpu-8', 'cpu-9']]].flatMap(([id, names]) =>
    (names as string[]).map((name) => frame(name, [1, 2], { of: { id: id as string, name: id as string } })))

  it('draws a y that only one cluster holds there alone, without a notice', () => {
    const pairs = xySeries(xy('load', 'cpu-1'), clusters())
    expect(pairs.series.map((s) => s.name)).toEqual(['cpu-1'])
    expect(pairs.xName).toBe('load')
    expect(pairs.yMissing).toBeUndefined()
    expect(pairs.left).toBeUndefined()
  })

  it('draws the others of every cluster and says so where no cluster holds the y', () => {
    const pairs = xySeries(xy('load', 'gone'), clusters())
    expect(pairs.series.map((s) => s.name)).toEqual(['cpu-1', 'cpu-2', 'cpu-8', 'cpu-9'])
    expect(pairs.yMissing).toBe('gone')
  })

  it('draws a series once where a y that names none stands beside one that does', () => {
    const panel: Panel = { kind: 'xychart', options: { mapping: 'manual', series: [{ x: by('A'), y: by('gone') }, { x: by('A'), y: by('B') }] } }
    const pairs = xySeries(panel, [frame('A', [1, 2, 3]), frame('B', [3, 2, 1]), frame('C', [2, 2, 2])])
    expect(pairs.series.map((s) => s.name)).toEqual(['B', 'C'])
    expect(pairs.yMissing).toBe('gone')
  })

  it('keeps the 0.9.2 picture where a y names the first series and no x is named', () => {
    const pairs = xySeries({ kind: 'xychart', options: { mapping: 'manual', series: [{ y: by('first') }] } }, queries())
    expect(pairs.series.map((s) => s.name)).toEqual(['second'])
    expect(pairs.xName).toBe('first')
    expect(pairs.xMissing).toBeUndefined()
  })

  it('keeps the 0.9.2 picture where a y names the first series and the x is not found', () => {
    const pairs = xySeries(xy('Time', 'first'), queries())
    expect(pairs.series.map((s) => s.name)).toEqual(['second'])
    expect(pairs.xName).toBe('first')
    expect(pairs.xMissing).toBe('Time')
  })

  const manual = (...series: object[]): Panel => ({ kind: 'xychart', options: { mapping: 'manual', series } })
  const abc = () => [frame('A', [1, 2, 3]), frame('B', [3, 2, 1]), frame('C', [2, 2, 2])]

  it('draws a series once where an entry with no y stands beside one that names it', () => {
    const panel = manual({ x: by('A'), y: by('B') }, { x: by('A') })
    expect(xySeries(panel, abc()).series.map((s) => s.name)).toEqual(['B', 'C'])
  })

  it('gives no entry name to the series drawn for a y that names only the first series', () => {
    const pairs = xySeries(manual({ y: by('first'), name: 'Latency' }), queries())
    expect(pairs.series.map((s) => [s.name, s.label])).toEqual([['second', undefined]])
  })

  it('draws the size series plain where nothing else is left to draw', () => {
    for (const entry of [{ x: by('Time'), y: by('first'), size: by('second') }, { x: by('first'), y: by('gone'), size: by('second') }, { x: by('first'), size: by('second') }]) {
      const pairs = xySeries(manual(entry), queries())
      expect(pairs.series.map((s) => s.name)).toEqual(['second'])
      expect(pairs.series[0].sizeFrame).toBeUndefined()
      expect(pairs.series[0].points.map((p) => p.size)).toEqual([undefined, undefined, undefined])
    }
  })

  it('draws the size series plain where the rest of its entry is drawn already', () => {
    const first = xySeries(manual({ x: by('A'), y: by('B') }, { x: by('A'), size: by('C') }), abc())
    expect(first.series.map((s) => [s.name, s.sizeFrame])).toEqual([['B', undefined], ['C', undefined]])
    const lost = xySeries(manual({ x: by('A'), y: by('gone'), size: by('C') }, { x: by('A'), y: by('B') }), abc())
    expect(lost.series.map((s) => [s.name, s.sizeFrame])).toEqual([['B', undefined], ['C', undefined]])
    expect(lost.yMissing).toBe('gone')
  })

  it('tells two x series of one name apart', () => {
    const frames = [frame('p1', [1, 2, 3]), frame('p2', [2, 2, 2]), frame('p1', [3, 2, 1], { refId: 'B' }), frame('p2', [4, 4, 4], { refId: 'B' })]
    const pairs = xySeries(manual({ x: by('A'), y: by('B') }, { x: by('B') }), frames)
    expect(pairs.series.map((s) => `${s.frame.refId} ${s.name}`)).toEqual(['B p1', 'B p2', 'A p1', 'A p2', 'B p2'])
  })

  it('draws a series against itself where the panel writes it as both', () => {
    expect(drawn(xy('first', 'first'), queries())).toEqual(['first'])
  })
})

describe('XY colour series', () => {
  const by = (name: string) => ({ matcher: { id: 'byName', options: name } })
  const fields = () => [frame('x', [1, 2, 3]), frame('y', [3, 2, 1], { refId: 'B' }), frame('z', [10, 20, 30], { refId: 'C' })]

  it('leaves the points the colour of their series unless the colour mode is thresholds or continuous', () => {
    const panel = (color: boolean, mode?: string): Panel => ({ kind: 'xychart', options: { mapping: 'manual', series: [{ x: by('x'), y: by('y'), ...(color ? { color: by('z') } : {}) }] }, ...(mode ? { fieldDefaults: { color: { mode } } } : {}) })
    const tokens = (html: string) => [...html.matchAll(/stroke="(var\(--color-series-\d+\))"/g)].map((m) => m[1])
    for (const mode of [undefined, 'palette-classic', 'fixed']) {
      const without = draw(panel(false, mode), fields().slice(0, 2))
      expect(tokens(without).length).toBeGreaterThan(0)
      expect([...new Set(tokens(draw(panel(true, mode), fields())))]).toEqual([...new Set(tokens(without))])
    }
  })
})

describe('axis words that would run into each other', () => {
  const xTicks = (html: string) => /data-testid="xy-x-ticks"[^>]*>(.*?)<\/div>/.exec(html)?.[1] ?? ''
  const spans = (html: string) => count(html, '<span')

  it('writes a time axis by its two ends', () => {
    for (const [kind, frames] of [['candlestick', roles()], ['trend', [frame('a', [1, 2, 3])]]] as const) {
      expect(draw({ kind, options: axesOn }, [...frames])).not.toContain('xy-x-ticks')
    }
  })

  it('writes fewer number ticks where their words are long', () => {
    const big = () => [frame('a', [0, 2_000_000, 4_000_000]), frame('b', [1, 2, 3], { refId: 'B' })]
    const short = spans(xTicks(draw({ kind: 'xychart', options: axesOn }, [frame('a', [0, 50, 100]), frame('b', [1, 2, 3], { refId: 'B' })])))
    const long = spans(xTicks(draw({ kind: 'xychart', options: axesOn, fieldDefaults: { unit: 'suffix: requests each' } }, big())))
    expect(short).toBeGreaterThanOrEqual(5)
    expect(long).toBeLessThanOrEqual(2)
  })

  const tops = (html: string) => [...(/data-testid="xy-ticks">(.*?)<\/div>/.exec(html)?.[1] ?? '').matchAll(/top:([\d.]+)%/g)].map((m) => Number(m[1])).sort((a, b) => a - b)
  const gaps = (v: number[]) => v.slice(1).map((t, i) => t - v[i])

  it('keeps the ticks of a symlog and of a wide log axis apart', () => {
    for (const [scale, values] of [[{ type: 'symlog' }, [0, 10, 1_000_000]], [{ type: 'log', log: 2 }, [1, 1000, 1_000_000_000]]] as const) {
      const at = tops(draw({ kind: 'trend', options: axesOn, ext: { 'fieldConfig.defaults.custom': { scaleDistribution: scale } } }, [frame('a', [...values])]))
      expect(at.length).toBeGreaterThanOrEqual(3)
      expect(at.length).toBeLessThanOrEqual(8)
      expect(Math.min(...gaps(at))).toBeGreaterThanOrEqual(10)
    }
  })
})

describe('candlestick lines in the tooltip', () => {
  const panel: Panel = { kind: 'candlestick', options: { includeAllFields: true, tooltip: { mode: 'multi' } } }

  it('keeps the value before a null at the end of a candle', () => {
    const at = (name: string, values: number[], refId: string, times: number[]) => frame(name, values, { refId, times })
    const candle = [at('open', [1], 'A', [1]), at('high', [4], 'B', [1]), at('low', [0], 'C', [1]), at('close', [3], 'D', [1])]
    const average = { ...at('average', [7, 7], 'E', [1, 2]), values: [7, null] } as unknown as Frame
    expect(draw(panel, [...candle, average])).toContain('average: 7')
  })

  it('reads a line once for all the candles, not once a candle', () => {
    const times = Array.from({ length: 120 }, (_, i) => (i + 1) * 0.05)
    const of = (name: string, refId: string) => frame(name, times.map(() => 1), { refId, times })
    let reads = 0
    const average = of('average', 'E')
    average.times = new Proxy(average.times, { get: (target, key) => { if (typeof key === 'string' && /^\d+$/.test(key)) reads++; return Reflect.get(target, key) as unknown } })
    draw(panel, [of('open', 'A'), of('high', 'B'), of('low', 'C'), of('close', 'D'), average])
    expect(reads).toBeLessThan(times.length * 10)
  })
})

describe('an XY point size turned back to nothing', () => {
  it('is written as the default under fixed, as the import wrote it there', () => {
    const panel: Panel = { kind: 'xychart', ext: { 'fieldConfig.defaults.custom': { pointSize: { fixed: 5 } }, 'kubeast.filled': [{ path: '/ext/fieldConfig.defaults.custom/pointSize/fixed', value: 5, why: 'filled' }] } }
    const form = panelForm(panel)
    const def = OPTION_DEFS.find((d) => d.id === 'xy.pointSize')!
    const saved = applyPanelForm(panel, { ...form, ...withOption(form, def, undefined) })
    expect(saved.ext?.['fieldConfig.defaults.custom']).toEqual({ pointSize: { fixed: 6 } })
  })
})
