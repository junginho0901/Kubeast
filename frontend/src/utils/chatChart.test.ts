import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SERIES_COLORS, chartsOf, colourNameOf, extent, formatTimeTick, formatValue, nearest, niceTicks, seriesColorsByName, type ChatChartData } from './chatChart'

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

// Each value index.css gives a token, in every block that sets it.
const tokenValues = (css: string, token: string) =>
  [...css.matchAll(new RegExp(`--color-${token}:\\s*([^;]+);`, 'g'))].map((m) => m[1].trim())

describe('series colours', () => {
  it('are the tokens of index.css, each set once to the colour the charts drew before', () => {
    const css = readFileSync('src/index.css', 'utf8')
    expect(SERIES_COLORS).toEqual(SERIES_BEFORE.map((_, i) => `var(--color-series-${i + 1})`))
    // the dark value, light's 600 step and High contrast's (DESIGN.md Data colours), and the dark value again on the sign-in pages
    SERIES_BEFORE.forEach((hex, i) => {
      const v = tokenValues(css, `series-${i + 1}`)
      expect([v[0], v.length, v[3]], `series-${i + 1}`).toEqual([hex, 4, hex])
    })
  })

  it('include every colour token a dashboard panel may name', () => {
    const css = readFileSync('src/index.css', 'utf8')
    const model = readFileSync('../services/dashboards-service-go/internal/model/validate.go', 'utf8')
    const block = model.match(/var ColorTokens = map\[string\]bool\{([\s\S]*?)\n\}/)?.[1] ?? ''
    const named = [...block.matchAll(/"([a-z0-9-]+)": true/g)].map((m) => m[1])
    expect(named.length).toBe(15)
    for (const token of named) expect(tokenValues(css, token), token).toHaveLength(token.startsWith('series-') ? 4 : 1)
  })
})

// 4-6: a chat graph colours a series by its name, as a panel set to "by series name" does
describe('seriesColorsByName', () => {
  const names = ['pod=web-1', 'pod=web-2', 'node=a', 'api', 'db', 'cache', 'queue', 'worker', 'ingress', 'dns', 'extra']

  // the series number (1 to 10) dashboards/format.ts `consistentToken` gives each name (FNV-1a of the name, mod 10), written out: shared code does not import a module
  const PANEL_TOKEN: Record<string, number> = { 'pod=web-1': 6, 'pod=web-2': 9, 'node=a': 10, api: 8, db: 4, cache: 6, queue: 1, worker: 8, ingress: 3, dns: 5, extra: 10 }

  it('gives a name the colour a panel gives it when no other name of the chart meets it', () => {
    for (const name of names) {
      expect(seriesColorsByName([name])[0], name).toBe(`var(--color-series-${PANEL_TOKEN[name]})`)
    }
  })

  it('does not depend on where the series stands when its names do not meet', () => {
    const a = seriesColorsByName(['api', 'db'])
    const b = seriesColorsByName(['db', 'api'])
    expect(b[0]).toBe(a[1])
    expect(b[1]).toBe(a[0])
  })

  it('is as a panel is: two names that meet on one colour keep it, and a colour never depends on the other series of the chart', () => {
    // pod=web-1 and cache both meet on series-6 on a panel too
    expect(seriesColorsByName(['pod=web-1', 'cache'])).toEqual(['var(--color-series-6)', 'var(--color-series-6)'])
    expect(seriesColorsByName(['cache'])[0]).toBe(seriesColorsByName(names)[names.indexOf('cache')])
    for (const c of seriesColorsByName(names)) expect(SERIES_COLORS).toContain(c)
  })

  it('goes by the name a panel gives the series (ai-service charts.py panel_name), else the label of an answer saved before', () => {
    // the panel's name for the series up{job="api", instance="a"} is series-2 on a panel; its chat label `instance=a` would be series-3
    const series = { label: 'instance=a', panel_name: 'up{job="api", instance="a"}', points: [] as [number, number][] }
    expect(colourNameOf(series)).toBe('up{job="api", instance="a"}')
    expect(seriesColorsByName([colourNameOf(series)])[0]).toBe('var(--color-series-2)')
    expect(seriesColorsByName(['instance=a'])[0]).toBe('var(--color-series-3)')
    expect(colourNameOf({ label: 'instance=a', points: [] })).toBe('instance=a')
  })
})
