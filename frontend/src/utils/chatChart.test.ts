import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SERIES_COLORS, chartsOf, extent, formatTimeTick, formatValue, nearest, niceTicks, type ChatChartData } from './chatChart'

const chart = (label = 'pod=web'): ChatChartData => ({ title: `t ${label}`, unit: '', promql: 'x', series: [{ label, points: [[0, 1], [60, 2]] }] })

describe('chartsOf', () => {
  it('keeps tool calls that carry a chart with points, in order', () => {
    const calls = [{ function: 'issues' }, { function: 'prometheus_query', chart: chart('a') }, null, { chart: { series: [] } }, { chart: chart('b') }]
    expect(chartsOf(calls).map((c) => c.series[0].label)).toEqual(['a', 'b'])
    expect(chartsOf(undefined)).toEqual([])
  })

  it('keeps only the last of charts the AI redid under one title', () => {
    const first = { ...chart('first try'), title: 'Memory' }
    const redo = { ...chart('redo'), title: 'Memory' }
    const cpu = { ...chart('cpu'), title: 'CPU' }
    expect(chartsOf([{ chart: first }, { chart: cpu }, { chart: redo }]).map((c) => c.series[0].label)).toEqual(['cpu', 'redo'])
  })
})

describe('scales', () => {
  it('starts the value axis at zero and gives a flat line room', () => {
    expect(extent([{ label: 'a', points: [[10, 5], [20, 7]] }])).toEqual({ t0: 10, t1: 20, v0: 0, v1: 7 })
    expect(extent([{ label: 'a', points: [[10, 0], [10, 0]] }])).toEqual({ t0: 10, t1: 11, v0: 0, v1: 1 })
    expect(extent([{ label: 'a', points: [[0, -3], [1, 2]] }]).v0).toBe(-3)
    expect(extent([])).toEqual({ t0: 0, t1: 1, v0: 0, v1: 1 })
  })

  it('picks round ticks', () => {
    expect(niceTicks(0, 100, 4)).toEqual([0, 25, 50, 75, 100])
    expect(niceTicks(0, 7, 4)).toEqual([0, 2, 4, 6])
    expect(niceTicks(0, 0.03, 3)).toEqual([0, 0.01, 0.02, 0.03])
    expect(niceTicks(5, 5)).toEqual([5])
  })

  it('finds the nearest point', () => {
    const pts: [number, number][] = [[0, 1], [60, 2], [120, 3]]
    expect(nearest(pts, 29)).toEqual([0, 1])
    expect(nearest(pts, 31)).toEqual([60, 2])
    expect(nearest(pts, 500)).toEqual([120, 3])
    expect(nearest([], 1)).toBeNull()
  })
})

describe('formatValue', () => {
  it('writes each unit the way people read it', () => {
    expect(formatValue(925_000_000, 'bytes')).toBe('882 MiB')
    expect(formatValue(512, 'bytes')).toBe('512 B')
    expect(formatValue(12.345, 'percent')).toBe('12.3%')
    expect(formatValue(0.25, 'cores')).toBe('250m')
    expect(formatValue(2, 'cores')).toBe('2')
    expect(formatValue(0.042, 'seconds')).toBe('42 ms')
    expect(formatValue(3.5, 'rate')).toBe('3.5/s')
    expect(formatValue(15_300, '')).toBe('15.3k')
    expect(formatValue(Number.NaN, 'bytes')).toBe('-')
  })

  it('writes time ticks with the date only across days', () => {
    const t = new Date(2026, 9, 19, 9, 5).getTime() / 1000
    expect(formatTimeTick(t, 3600)).toBe('09:05')
    expect(formatTimeTick(t, 3 * 86400)).toBe('10-19 09:05')
  })
})

// The colours the charts drew before the tokens, in their order.
const SERIES_BEFORE = ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24', '#f87171', '#f472b6', '#22d3ee', '#a3e635', '#fb923c', '#c084fc']
// High contrast: Tailwind's 700 of the same hues (DESIGN.md Data colours)
const SERIES_CONTRAST = ['#0369a1', '#6d28d9', '#047857', '#b45309', '#b91c1c', '#be185d', '#0e7490', '#4d7c0f', '#c2410c', '#7e22ce']

// Each value index.css gives a token, in every block that sets it.
const tokenValues = (css: string, token: string) =>
  [...css.matchAll(new RegExp(`--color-${token}:\\s*([^;]+);`, 'g'))].map((m) => m[1].trim())

describe('series colours', () => {
  // set to the colour the charts drew before, in high contrast to its own, and set back for the sign-in pages
  it('are the tokens of index.css, in the colours the charts drew before and in high contrast', () => {
    const css = readFileSync('src/index.css', 'utf8')
    expect(SERIES_COLORS).toEqual(SERIES_BEFORE.map((_, i) => `var(--color-series-${i + 1})`))
    SERIES_BEFORE.forEach((hex, i) => expect(tokenValues(css, `series-${i + 1}`), `series-${i + 1}`).toEqual([hex, SERIES_CONTRAST[i], hex]))
  })

  it('include every colour token a dashboard panel may name', () => {
    const css = readFileSync('src/index.css', 'utf8')
    const model = readFileSync('../services/dashboards-service-go/internal/model/validate.go', 'utf8')
    const block = model.match(/var ColorTokens = map\[string\]bool\{([\s\S]*?)\n\}/)?.[1] ?? ''
    const named = [...block.matchAll(/"([a-z0-9-]+)": true/g)].map((m) => m[1])
    expect(named.length).toBe(15)
    // each series is set in @theme, in high contrast and on the sign-in pages; the others once
    for (const token of named) expect(tokenValues(css, token), token).toHaveLength(token.startsWith('series-') ? 3 : 1)
  })
})
