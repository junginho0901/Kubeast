import { describe, expect, it } from 'vitest'

import type { Panel } from '../model'
import { barWithout, histWithout, slicesWithout, type BarModel, type Histogram, type Slice } from './distribution'
import { legendDrawn, legendLayoutOf, legendMatchesLabels, limitRows } from './legendLayout'

const panel = (legend: object | undefined): Panel => ({ kind: 'barchart', options: legend === undefined ? {} : { legend } } as Panel)

describe('the legend options every panel kind reads the same way', () => {
  it('reads Grafana\'s keys and the two Kubeast adds', () => {
    const l = legendLayoutOf(panel({ placement: 'right', displayMode: 'table', calcs: ['max', 3, 'mean'], width: 180, overflow: 'wrap', limit: 4.7, sortBy: 'Max', sortDesc: true }))
    expect(l).toMatchObject({ show: true, table: true, right: true, calcs: ['max', 'mean'], width: '180px', wrap: true, limit: 4, sortBy: 'Max', sortDesc: true })
  })

  it('takes a CSS width of numbers, units and min, max, clamp, calc, and leaves any other CSS out', () => {
    const w = (v: unknown) => legendLayoutOf(panel({ width: v })).width
    expect(w(200)).toBe('200px')
    expect(w('max(200px, 20%)')).toBe('max(200px, 20%)')
    expect(w(' clamp(10rem, 25%, 30ch) ')).toBe('clamp(10rem, 25%, 30ch)')
    expect(w('calc(100% - 4rem)')).toBe('calc(100% - 4rem)')
    // a string of digits is px as a number is; zero, a negative width and two values left out, so the legend keeps its own width
    expect(w('200')).toBe('200px')
    expect(w('12.5')).toBe('12.5px')
    expect(w('50%')).toBe('50%')
    for (const bad of ['red', 'url(x)', 'max(200px', '200px; color: red', 'max(200px))', '', 'var(--w)', 'expression(1)', '0', '0px', '0%', '00', '-5px', '-5', '+5px', '200px 300px', 0, -4, null, {}]) expect(w(bad)).toBeNull()
  })

  it('keeps a kind\'s own side until the options name one, and takes none of a bad width or limit', () => {
    expect(legendLayoutOf(panel(undefined), true).right).toBe(true)
    expect(legendLayoutOf(panel({ placement: 'bottom' }), true).right).toBe(false)
    expect(legendLayoutOf(panel({ width: -3, limit: 0 }))).toMatchObject({ width: null, limit: null })
  })

  it('draws a legend of one series as it does of several, and never a hidden one', () => {
    expect(legendDrawn(legendLayoutOf(panel(undefined)), 1)).toBe(true)
    expect(legendDrawn(legendLayoutOf(panel({ showLegend: true })), 1)).toBe(true)
    expect(legendDrawn(legendLayoutOf(panel(undefined)), 2)).toBe(true)
    expect(legendDrawn(legendLayoutOf(panel({ showLegend: false })), 2)).toBe(false)
    expect(legendDrawn(legendLayoutOf(panel({ displayMode: 'hidden', showLegend: true })), 2)).toBe(false)
    expect(legendDrawn(legendLayoutOf(panel({ showLegend: true })), 0)).toBe(false)
  })
})

describe('the legend limit', () => {
  it('lists the first rows and says how many are left, and all of them after Show all', () => {
    expect(limitRows([0, 1, 2, 3, 4], 2, false)).toEqual({ rows: [0, 1], more: 3 })
    expect(limitRows([0, 1, 2, 3, 4], 2, true)).toEqual({ rows: [0, 1, 2, 3, 4], more: 0 })
    expect(limitRows([0, 1], 2, false)).toEqual({ rows: [0, 1], more: 0 })
    expect(limitRows([0, 1, 2], null, false)).toEqual({ rows: [0, 1, 2], more: 0 })
  })
})

describe('the legend filter by label', () => {
  const entries = [
    { name: 'web', labels: { pod: 'web-1', zone: 'a' } },
    { name: 'db', labels: { pod: 'db-1', zone: 'b' } },
    { name: 'cache' },
  ]
  it('matches a name, a label value or a label name; no text keeps every entry', () => {
    expect(legendMatchesLabels(entries, '')).toEqual([0, 1, 2])
    expect(legendMatchesLabels(entries, 'WEB')).toEqual([0])
    expect(legendMatchesLabels(entries, 'db-1')).toEqual([1])
    expect(legendMatchesLabels(entries, 'zone')).toEqual([0, 1])
  })
  it('takes key=value as that label holding the text, and nothing else', () => {
    expect(legendMatchesLabels(entries, 'zone=b')).toEqual([1])
    expect(legendMatchesLabels(entries, 'pod=-1')).toEqual([0, 1])
    expect(legendMatchesLabels(entries, 'name=web')).toEqual([])
  })
  it('finds a part of a default series name written as a selector, quotes and all', () => {
    const named: { name: string; labels: Record<string, string> }[] = [
      { name: 'up{job="api", instance="a"}', labels: { job: 'api', instance: 'a' } },
      { name: 'up{job="db", instance="b"}', labels: { job: 'db', instance: 'b' } },
      { name: 'cpu', labels: { job: 'api' } },
    ]
    // in the name, and in the label with its quotes left off
    expect(legendMatchesLabels(named, 'job="api"')).toEqual([0, 2])
    expect(legendMatchesLabels(named, 'job=api')).toEqual([0, 2])
    expect(legendMatchesLabels(named, 'instance="b"')).toEqual([1])
    expect(legendMatchesLabels(named, 'job="api", instance="a"')).toEqual([0])
  })
})

describe('what a hidden legend entry leaves of the drawing', () => {
  it('works the stack out again from the bar series left', () => {
    const cell = (value: number) => ({ value, labels: {}, field: { token: 'series-1', name: 'x' } })
    const model = {
      xs: ['a', 'b'],
      series: [{ key: '1', name: 's1', token: 'series-1' }, { key: '2', name: 's2', token: 'series-2' }, { key: '3', name: 's3', token: 'series-3' }],
      cells: [[cell(1), cell(2), cell(3)], [cell(4), cell(5), cell(6)]],
      stacking: 'normal', timeX: false, colourByBar: false, notes: [],
    } as unknown as BarModel
    expect(barWithout(model, new Set())).toEqual({ model, kept: [0, 1, 2] })
    const out = barWithout(model, new Set([1]))
    expect(out.kept).toEqual([0, 2])
    expect(out.model.series.map((s) => s.name)).toEqual(['s1', 's3'])
    expect(out.model.cells[1].map((c) => c?.value)).toEqual([4, 6])
  })

  it('closes the pie up on the slices left, shares of those', () => {
    const slice = (index: number, value: number): Slice => ({ index, name: `s${index}`, labels: {}, value, percent: 0, token: 'series-1', field: { token: 'series-1', name: `s${index}` }, from: 0, to: 0 })
    const out = slicesWithout([slice(0, 10), slice(1, 30), slice(2, 60)], new Set([2]))
    expect(out.kept).toEqual([0, 1])
    expect(out.slices.map((s) => Math.round(s.percent))).toEqual([25, 75])
    expect(out.slices[0].from).toBe(0)
    expect(out.slices[1].from).toBeCloseTo(0.25)
    expect(out.slices[1].to).toBeCloseTo(1)
  })

  it('takes the tallest bin of the histogram series left', () => {
    const hist: Histogram = { edges: [0, 1, 2], max: 9, series: [{ name: 'a', token: 't1', counts: [9, 1] }, { name: 'b', token: 't2', counts: [2, 3] }] }
    const out = histWithout(hist, new Set([0]))
    expect(out.kept).toEqual([1])
    expect(out.hist.max).toBe(3)
    expect(out.hist.series).toHaveLength(1)
  })
})
