import { describe, expect, it } from 'vitest'

import type { Panel, Thresholds } from '../model'
import type { Frame } from '../queries'
import { OPTION_DEFS } from '../edit/panel/optionTable'
import { axisShare, barModelOf, heatColorOf, heatPaint, pieCutOf, slicesOf, tipRows } from './distribution'
import { bandPaint, textSizes, thresholdBands } from './numberLook'

// The rules of the number panels' looks: text sizes, gradient bands, schemes, a value a slice or bar, tooltip order.

const panel = (kind: string, options: Record<string, unknown> = {}): Panel => ({ kind, options })
const frame = (name: string, values: number[]): Frame => ({ refId: 'A', name, labels: {}, times: values.map((_, i) => i + 1), values })
const steps: Thresholds = { mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 50, color: 'state-warn' }, { value: 80, color: 'state-crit' }] }

describe('written text sizes', () => {
  it('keeps them from 8 to 200 px and has none where nothing is written', () => {
    expect(textSizes(panel('stat', { text: { titleSize: 2, valueSize: 40, percentSize: 999 } }))).toEqual({ title: 8, value: 40, percent: 200 })
    expect(textSizes(panel('stat', { text: { valueSize: '40' } }))).toEqual({ title: undefined, value: undefined, percent: undefined })
  })
})

describe('gradient bands', () => {
  it('is one band a threshold step with hard edges, those off the scale left out', () => {
    expect(thresholdBands(steps, 0, 100)).toEqual([{ from: 0, to: 0.5, token: 'state-ok' }, { from: 0.5, to: 0.8, token: 'state-warn' }, { from: 0.8, to: 1, token: 'state-crit' }])
    expect(thresholdBands(steps, 0, 40)).toEqual([{ from: 0, to: 1, token: 'state-ok' }])
  })

  it('paints one colour for one band and repeats each edge for more, so no colours are blended', () => {
    const bands = thresholdBands(steps, 0, 100)
    expect(bandPaint(bands, 0, 0.4, 'right')).toBe('var(--color-state-ok)')
    expect(bandPaint(bands, 0, 0.625, 'right')).toBe('linear-gradient(to right, var(--color-state-ok) 0.00% 80.00%, var(--color-state-warn) 80.00% 100.00%)')
    expect(bandPaint([], 0, 1, 'top')).toBeUndefined()
  })
})

describe('heatmap colours', () => {
  const colour = (color: Record<string, unknown>) => heatColorOf(panel('heatmap', { color }))

  it('draws a one-hue scheme by strength and a scheme of several hues in steps', () => {
    expect(heatPaint(colour({ mode: 'scheme', scheme: 'Oranges' }), 'series-1', 0.3)).toEqual({ token: 'state-warn', strength: 0.3 })
    expect(heatPaint(colour({ mode: 'scheme', scheme: 'RdYlGn' }), 'series-1', 0).token).toBe('state-crit')
    expect(heatPaint(colour({ mode: 'scheme', scheme: 'RdYlGn' }), 'series-1', 1).token).toBe('state-ok')
  })

  it('keeps one colour for a scheme it does not know and for a panel that writes none', () => {
    expect(heatPaint(colour({ mode: 'scheme', scheme: 'Nope' }), 'series-1', 0.5)).toEqual({ token: 'series-1', strength: 0.5 })
    expect(heatPaint(colour({ scheme: 'Oranges' }), 'series-1', 0.5)).toEqual({ token: 'series-1', strength: 0.5 })
  })

  it('reads color.fill in the opacity mode only', () => {
    expect(heatPaint(colour({ mode: 'opacity', fill: 'dark-red' }), 'series-1', 1).token).toBe('state-crit')
    expect(heatPaint(colour({ fill: 'dark-red' }), 'series-1', 1).token).toBe('series-1')
  })
})

describe('a value a slice or a bar', () => {
  const each = { 'kubeast.draw': { eachValue: true } }
  const frames = [frame('a', Array.from({ length: 30 }, (_, i) => i + 1))]

  it('draws one a series without the switch', () => {
    expect(slicesOf(panel('piechart'), frames)).toHaveLength(1)
    expect(pieCutOf(panel('piechart'), frames)).toBe(0)
    expect(barModelOf(panel('barchart'), frames).xs).toHaveLength(1)
  })

  it('draws at most 25 unless a limit is written, and says how many are left out', () => {
    expect(slicesOf(panel('piechart', each), frames)).toHaveLength(25)
    expect(pieCutOf(panel('piechart', each), frames)).toBe(5)
    const bars = barModelOf(panel('barchart', each), frames)
    expect(bars.xs).toHaveLength(25)
    expect(bars.cut).toBe(5)
    expect(barModelOf(panel('barchart', { ...each, reduceOptions: { limit: 3 } }), frames).xs).toHaveLength(3)
  })
})

describe('the lines of an "all" tooltip', () => {
  const rows = [2, 0, 3, 1]
  const lines = (tooltip: Record<string, unknown>) => tipRows(panel('piechart', { tooltip }), rows, (v) => v)

  it('keeps their order unless sorted, and keeps zeros unless hidden', () => {
    expect(lines({})).toEqual([2, 0, 3, 1])
    expect(lines({ sort: 'asc' })).toEqual([0, 1, 2, 3])
    expect(lines({ sort: 'desc', hideZeros: true })).toEqual([3, 2, 1])
  })
})

describe('a bar chart value on its axis', () => {
  it('places by the value, its logarithm or the symmetric logarithm', () => {
    expect(axisShare({ type: 'linear', base: 10, linearThreshold: 1 }, 0, 100, 1, 50)).toBe(0.5)
    expect(axisShare({ type: 'log', base: 10, linearThreshold: 1 }, 1, 100, 1, 10)).toBeCloseTo(0.5)
    expect(axisShare({ type: 'log', base: 10, linearThreshold: 1 }, 0, 100, 1, 0)).toBe(0)
    expect(axisShare({ type: 'symlog', base: 10, linearThreshold: 1 }, -9, 9, 1, 0)).toBeCloseTo(0.5)
  })
})

describe('the editor controls of the number panels', () => {
  it('writes text by default for a bar gauge value, so that choosing the value colour is written', () => {
    const def = OPTION_DEFS.find((d) => d.id === 'bargauge.valueMode')!
    expect([def.fallback, def.choices]).toEqual(['text', ['text', 'color', 'hidden']])
  })
})
