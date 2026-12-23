import { describe, expect, it } from 'vitest'
import type uPlot from 'uplot'

import type { Panel } from '../model'
import type { Frame } from '../queries'
import { positionToken } from '../format'
import { byThresholdsOf, fieldFor, matches, mergedCustom, seriesByToken, valueColouring, valueToken } from './common'
import { plotOptions, type Custom, type PlotArgs } from './timeseries'
import { hiddenFrom, stackData, stackPlanOf, transformValues } from './seriesDraw'

// Per-series overrides of a time series panel (custom.* of an override), the matchers that pick the series, and the colour
// schemes that run along the value. The panels are cut down from kube-prometheus k8s-resources-node "CPU Usage",
// Node Exporter Full "Exporter Processes Memory" and "CPU" and "Network Traffic", and dotdc k8s-views-global "Global CPU Usage".

const frame = (name: string, values: (number | null)[], extra: Partial<Frame> = {}): Frame => ({ refId: 'A', name, labels: {}, times: values.map((_, i) => 100 + i * 100), values, ...extra }) as Frame
const panelOf = (custom: Record<string, unknown>, overrides: Panel['overrides'], extra: Partial<Panel> = {}): Panel => ({
  kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], ext: { 'fieldConfig.defaults.custom': custom }, overrides, ...extra,
}) as Panel
const byName = (name: string, set: Record<string, unknown>) => ({ matcher: { kind: 'byName', value: name }, set })

describe('the matchers', () => {
  it('byNames includes or excludes the listed names (what a legend click saves)', () => {
    const p = panelOf({}, [{ matcher: { kind: 'byNames', value: { mode: 'exclude', names: ['a', 'b'] } }, set: { 'custom.hideFrom': { viz: true } } }])
    expect(fieldFor(p, frame('a', [1]), 0).over).toBeUndefined()
    expect(fieldFor(p, frame('c', [1]), 2).over?.hideFrom?.viz).toBe(true)
    const inc = panelOf({}, [{ matcher: { kind: 'byNames', value: { mode: 'include', names: ['a'] } }, set: { 'custom.lineWidth': 2 } }])
    expect(fieldFor(inc, frame('a', [1]), 0).over?.lineWidth).toBe(2)
    expect(fieldFor(inc, frame('b', [1]), 1).over).toBeUndefined()
  })

  it('gives the matcher rule to a table that picks its columns by it (exported)', () => {
    expect(matches({ kind: 'byName', value: 'a' }, frame('a', [1]), 'a')).toBe(true)
    expect(matches({ kind: 'byRegexp', value: '/^x/' }, frame('a', [1]), 'xa')).toBe(true)
    expect(matches({ kind: 'byNames', value: { mode: 'include', names: ['b'] } }, frame('a', [1]), 'a')).toBe(false)
  })

  it('byValue picks the series whose reduced value passes', () => {
    const p = panelOf({}, [{ matcher: { kind: 'byValue', value: { reducer: 'max', op: 'gte', value: 10 } }, set: { 'custom.lineWidth': 2 } }])
    expect(fieldFor(p, frame('big', [1, 12]), 0).over?.lineWidth).toBe(2)
    expect(fieldFor(p, frame('small', [1, 3]), 1).over).toBeUndefined()
  })
})

describe('P-R1: per-series draw settings', () => {
  // k8s-resources-node "CPU Usage": the panel stacks, the capacity lines are stack none
  const cpu = panelOf({ stacking: { mode: 'normal', group: 'A' }, fillOpacity: 10 }, [
    byName('max capacity', { 'custom.stacking': { mode: 'none', group: 'A' }, 'custom.lineStyle': { fill: 'dash', dash: [10, 10] }, 'custom.fillOpacity': 0, 'custom.hideFrom': { tooltip: true, viz: false, legend: false } }),
  ])
  const frames = [frame('pod-a', [1, 2]), frame('pod-b', [3, 4]), frame('max capacity', [8, 8])]
  const fields = frames.map((f, i) => fieldFor(cpu, f, i))

  it('keeps a capacity line off the stack of pod usage', () => {
    const plan = stackPlanOf(fields, { mode: 'normal', group: 'A' })
    expect(plan.map((p) => p.mode)).toEqual(['normal', 'normal', 'none'])
    expect(stackData(frames.map((f) => f.values), 'normal', new Set(), plan)).toEqual([[1, 2], [4, 6], [8, 8]])
    // without the plan the capacity would pile on the pods
    expect(stackData(frames.map((f) => f.values), 'normal')[2]).toEqual([12, 14])
  })

  it('stacks a group of its own apart from the first (Node Exporter "CPU": Guest is none)', () => {
    const rows = [[10, 10], [20, 20], [5, 5]]
    const plan = stackPlanOf([{}, {}, { over: { stacking: { mode: 'normal', group: 'B' } } }], { mode: 'percent', group: 'A' })
    const out = stackData(rows, 'percent', new Set(), plan)
    // A is percent of 30; the B series is the only one of its group, so it reads 100
    expect(out[1]).toEqual([100, 100])
    expect(out[2]).toEqual([5, 5])
  })

  it('draws the series with its own dash, width and no fill, the rest as the panel says', () => {
    const args: PlotArgs = {
      width: 300, height: 100, fields, colors: ['r', 'g', 'b'], fills: ['fa', 'fb', undefined], axis: 'x', grid: 'x', custom: { fillOpacity: 10 } as Custom, hidden: new Set(), forced: false, fromSec: 0, toSec: 100,
      stack: 'normal', plan: stackPlanOf(fields, { mode: 'normal', group: 'A' }),
    }
    const o = plotOptions(args)
    expect(o.series?.[3].dash).toEqual([10, 10])
    expect(o.series?.[1].dash).toBeUndefined()
    // the capacity line is not stacked: no band for it, and a fill of its own (here none)
    expect(o.bands).toEqual([{ series: [2, 1], fill: 'fb' }])
    expect(o.series?.[3].fill).toBeUndefined()
    expect(o.series?.[1].fill).toBe('fa')
  })

  it('leaves a series with hideFrom.viz out of the drawing and so out of the y range (Node Exporter "Virtual Memory Limit")', () => {
    const p = panelOf({}, [byName('Virtual Memory Limit', { 'custom.hideFrom': { viz: true, legend: false, tooltip: false } })])
    const fs = [fieldFor(p, frame('RSS', [1, 2]), 0), fieldFor(p, frame('Virtual Memory Limit', [9e9, 9e9]), 1)]
    const o = plotOptions({ width: 300, height: 100, fields: fs, colors: ['r', 'g'], fills: [undefined, undefined], axis: 'x', grid: 'x', custom: {}, hidden: new Set(), forced: false, fromSec: 0, toSec: 100 })
    expect(o.series?.[1].show).toBe(true)
    expect(o.series?.[2].show).toBe(false)
    expect([...hiddenFrom(fs, 'viz')]).toEqual([1])
    expect([...hiddenFrom(fs, 'tooltip')]).toEqual([])
  })

  it('stacks the negative-Y series below zero apart from the series above (kube-prometheus "Network Utilisation": Receive 100, Transmit 80)', () => {
    const fs = [{}, { over: { transform: 'negative-Y' } }]
    const plan = stackPlanOf(fs, { mode: 'normal', group: 'A' })
    expect(plan.map((p) => !!p.negative)).toEqual([false, true])
    const drawn = [[100], [80]].map((row, k) => transformValues(row, (fs[k] as { over?: { transform?: string } }).over?.transform))
    expect(stackData(drawn, 'normal', new Set(), plan)).toEqual([[100], [-80]])
    // a second negative-Y series goes on below the first, a third positive one on above the first
    expect(stackData([[100], [-80], [-20], [5]], 'normal', new Set(), [{ mode: 'normal', group: 'A' }, { mode: 'normal', group: 'A', negative: true }, { mode: 'normal', group: 'A', negative: true }, { mode: 'normal', group: 'A' }])).toEqual([[100], [-80], [-100], [105]])
  })

  it('stacks a series with a negative value on the side its series is on, so its band and its line agree (A 10, B -3: B stacks to 7)', () => {
    const plain = [{ mode: 'normal' as const, group: 'A' }, { mode: 'normal' as const, group: 'A' }]
    expect(stackData([[10, 10], [-3, -3]], 'normal', new Set(), plain)).toEqual([[10, 10], [7, 7]])
    const fs = [0, 1].map((i) => fieldFor(panelOf({}, []), frame(`s${i}`, [1]), i))
    const o = plotOptions({ width: 300, height: 100, fields: fs, colors: ['r', 'g'], fills: ['a', 'b'], axis: 'x', grid: 'x', custom: {} as Custom, hidden: new Set(), forced: false, fromSec: 0, toSec: 100, stack: 'normal', plan: plain })
    expect(o.bands).toEqual([{ series: [2, 1], fill: 'b' }])
  })

  it('fills a below-zero series down to the one below it, not to the series above zero', () => {
    const neg = { over: { transform: 'negative-Y' as const } }
    const fs = [{}, neg, neg].map((f, i) => ({ ...fieldFor(panelOf({}, []), frame(`s${i}`, [1]), i), ...f }))
    const o = plotOptions({ width: 300, height: 100, fields: fs, colors: ['r', 'g', 'b'], fills: ['a', 'b', 'c'], axis: 'x', grid: 'x', custom: {} as Custom, hidden: new Set(), forced: false, fromSec: 0, toSec: 100, stack: 'normal', plan: stackPlanOf(fs, { mode: 'normal', group: 'A' }) })
    expect(o.bands).toEqual([{ series: [3, 2], fill: 'c' }])
  })

  it('turns the sign of a negative-Y series for the drawing and gives a constant series its first value', () => {
    expect(transformValues([1, null, 3], 'negative-Y')).toEqual([-1, null, -3])
    expect(transformValues([1, 2, null], 'constant')).toEqual([1, 1, 1])
    expect(transformValues([null, 7, 9], 'constant')).toEqual([7, 7, 7])
    expect(transformValues([1, 2], undefined)).toEqual([1, 2])
    const p = panelOf({}, [{ matcher: { kind: 'byRegexp', value: '/.*transmit.*/' }, set: { 'custom.transform': 'negative-Y' } }])
    expect(fieldFor(p, frame('eth0 transmit', [1]), 0).over?.transform).toBe('negative-Y')
  })

  it('merges a whole value over the panel default and leaves the panel alone', () => {
    const base: Custom = { lineWidth: 1, stacking: { mode: 'normal' } }
    const merged = mergedCustom(base, { stacking: { mode: 'none' } })
    expect(merged.stacking?.mode).toBe('none')
    expect(merged.lineWidth).toBe(1)
    expect(base.stacking?.mode).toBe('normal')
    expect(mergedCustom(base, undefined)).toBe(base)
  })

  it('reads the links of an override that is not on a table', () => {
    const p = panelOf({}, [byName('a', { links: [{ title: 'open', url: 'https://x/${__value.raw}', targetBlank: true }, { title: 'none' }] })])
    expect(fieldFor(p, frame('a', [1]), 0).links).toEqual([{ url: 'https://x/${__value.raw}', title: 'open', newTab: true }])
    expect(fieldFor(p, frame('b', [1]), 1).links).toBeUndefined()
  })
})

describe('P-R2: colour schemes that run along the value', () => {
  // dotdc k8s-views-global "Global CPU Usage": a bar gauge in continuous-GrYlRd, thresholds that would paint 90% green
  const gauge = { kind: 'bargauge', queries: [], fieldDefaults: { color: { mode: 'continuous-GrYlRd' }, thresholds: { mode: 'absolute', steps: [{ value: null, color: 'state-ok' }] } } } as unknown as Panel
  const field = fieldFor(gauge, frame('cpu', [10]), 3)

  it('colours 90% crit and 10% ok by where the value falls, not by the series number', () => {
    expect(valueToken(field, 90, 0, 100, valueColouring(gauge))).toBe('state-crit')
    expect(valueToken(field, 10, 0, 100, valueColouring(gauge))).toBe('state-ok')
    expect(valueToken(field, 50, 0, 100, valueColouring(gauge))).toBe('state-warn')
    expect(valueToken(field, null, 0, 100, valueColouring(gauge))).toBe(field.token)
  })

  it('reads the reverse and the one-colour schemes, and the series colour for shades', () => {
    expect(positionToken('continuous-RdYlGr', 0.9)).toBe('state-ok')
    expect(positionToken('continuous-blues', 0.9)).toBe('state-info')
    expect(positionToken('shades', 0.9)).toBeUndefined()
    expect(valueToken(field, 90, 0, 100, 'shades')).toBe(field.token)
  })

  it('keeps the thresholds default and the series colour for other modes', () => {
    const plain = { kind: 'stat', queries: [] } as unknown as Panel
    const fixed = { kind: 'bargauge', queries: [], fieldDefaults: { color: { mode: 'fixed', token: 'series-3' } } } as unknown as Panel
    expect(valueColouring(plain)).toBe('thresholds')
    expect(valueColouring(plain, false)).toBe(false)
    expect(byThresholdsOf(plain)).toBe(true)
    expect(byThresholdsOf(fixed)).toBe(false)
    expect(byThresholdsOf(gauge)).toBe(false)
  })

  it('reads Blue-Purple, and keeps a fixed override colour on the field', () => {
    expect(positionToken('continuous-BlPu', 0.1)).toBe('state-info')
    expect(positionToken('continuous-BlPu', 0.9)).toBe('series-2')
    const p = panelOf({}, [byName('x', { color: { mode: 'fixed', fixedColor: 'blue' } })])
    expect(fieldFor(p, frame('x', [1]), 0).pinned).toBe(true)
    expect(fieldFor(p, frame('y', [1]), 1).pinned).toBeUndefined()
  })

  it('places seriesBy among all the panel\'s series, as Grafana\'s default min and max are (A ends at 10, B at 100)', () => {
    const p = { kind: 'timeseries', queries: [], fieldDefaults: { color: { mode: 'continuous-GrYlRd' } }, ext: { 'fieldConfig.defaults.color': { seriesBy: 'last' } } } as unknown as Panel
    const a = frame('a', [0, 10])
    const b = frame('b', [0, 100])
    const pool = [...a.values, ...b.values]
    expect(seriesByToken(p, a, fieldFor(p, a, 0), pool)).toBe('state-ok')
    expect(seriesByToken(p, b, fieldFor(p, b, 1), pool)).toBe('state-crit')
  })

  it('does not take a boolean for how a value is coloured (the type says string or false)', () => {
    // @ts-expect-error a boolean is not a colouring; E's bar gauge line passed one before this
    valueToken(field, 90, 0, 100, true)
    expect(valueToken(field, 90, 0, 100, false)).toBe(field.token)
  })

  it('colours a time series by seriesBy last of its own range', () => {
    const p = { kind: 'timeseries', queries: [], fieldDefaults: { color: { mode: 'continuous-GrYlRd' }, max: 100 }, ext: { 'fieldConfig.defaults.color': { mode: 'continuous-GrYlRd', seriesBy: 'last' } } } as unknown as Panel
    const hot = frame('hot', [10, 95])
    const cold = frame('cold', [95, 10])
    expect(seriesByToken(p, hot, fieldFor(p, hot, 0))).toBe('state-crit')
    expect(seriesByToken(p, cold, fieldFor(p, cold, 1))).toBe('state-ok')
    const palette = { kind: 'timeseries', queries: [], fieldDefaults: { color: { mode: 'palette-classic' } } } as unknown as Panel
    expect(seriesByToken(palette, hot, fieldFor(palette, hot, 0))).toBeUndefined()
  })
})

describe('the plot of a series with no override', () => {
  it('is the panel as before: no over on the field, the same series options for each', () => {
    const p = panelOf({ lineWidth: 2 }, [])
    const f = fieldFor(p, frame('a', [1, 2]), 0)
    expect(f.over).toBeUndefined()
    const o: uPlot.Options = plotOptions({ width: 300, height: 100, fields: [f], colors: ['r'], fills: [undefined], axis: 'x', grid: 'x', custom: { lineWidth: 2 }, hidden: new Set(), forced: false, fromSec: 0, toSec: 100 })
    expect(o.series?.[1].width).toBe(2)
  })
})
