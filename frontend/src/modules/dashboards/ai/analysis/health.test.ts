import { describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key) }) }))

import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'

import { HealthStrip } from './AnalysisLayer'
import { drawBands } from './bands'
import { healthBands, healthOffered, healthSegments, levelOf, severityOf, severityOfColor, stepValues, worstFirst } from './health'
import type { AnalysisSeries } from './types'

const T = { mode: 'absolute', steps: [{ value: null }, { value: 70 }, { value: 90 }] }
const ser = (name: string, values: (number | null)[], t0 = 1000): AnalysisSeries => ({ name, times: values.map((_, i) => t0 + i * 60), values })

describe('the health strip of a panel', () => {
  it('H1: steps after the first are the levels; percentage mode and no steps have none', () => {
    expect(stepValues(T)).toEqual([70, 90])
    expect(stepValues({ mode: 'percentage', steps: T.steps })).toEqual([])
    expect(stepValues(undefined)).toEqual([])
    expect(stepValues({ mode: 'absolute', steps: [{ value: null }] })).toEqual([])
    expect([50, 70, 89, 90, 120].map((v) => levelOf(v, [70, 90]))).toEqual([0, 1, 1, 2, 2])
    expect([-1, 0, 1, 2].map((l) => severityOf(l, 2))).toEqual(['none', 'ok', 'warn', 'crit'])
  })

  it('H2: runs of one level join, each ends where the next starts, the series standing highest where the stretch begins is named', () => {
    const segs = healthSegments([ser('a', [10, 20, 75, 80, 95, 30]), ser('b', [10, 10, 10, 85, 10, 10])], T)
    expect(segs.map((s) => [s.level, s.from, s.to, s.series])).toEqual([
      [0, 1000, 1120, 'a'],
      [1, 1120, 1240, 'a'],
      [2, 1240, 1300, 'a'],
      [0, 1300, 1360, 'a'],
    ])
    const other = healthSegments([ser('a', [10, 75, 75]), ser('b', [10, 10, 95])], T)
    expect(other.map((s) => [s.level, s.series])).toEqual([[0, 'a'], [1, 'a'], [2, 'b']])
  })

  it('H3: a time with no value is its own stretch; no steps or one time gives nothing', () => {
    const segs = healthSegments([ser('a', [10, null, null, 95])], T)
    expect(segs.map((s) => s.level)).toEqual([0, -1, 2])
    expect(segs[1].severity).toBe('none')
    expect(healthSegments([ser('a', [1, 2, 3])], undefined)).toEqual([])
    expect(healthSegments([ser('a', [100])], T)).toEqual([])
    expect(healthOffered(T, [ser('a', [1, 2])])).toBe(true)
    expect(healthOffered(undefined, [ser('a', [1, 2])])).toBe(false)
    expect(healthOffered(T, [ser('a', [1])])).toBe(false)
  })

  it('H4: bands are the stretches past a limit, names and times only; worstFirst puts the highest, then the newest, first', () => {
    const segs = healthSegments([ser('a', [10, 75, 10, 95, 10, 75])], T)
    const b = healthBands(segs)
    expect(b.map((x) => [x.kind, x.series, x.from, x.to])).toEqual([['health', 'a', 1060, 1120], ['health', 'a', 1180, 1240], ['health', 'a', 1300, 1360]])
    expect(Object.keys(b[0]).sort()).toEqual(['from', 'kind', 'series', 'to'])
    expect(worstFirst(segs, 2).map((s) => s.level)).toEqual([2, 1])
    expect(worstFirst(segs, 2)[1].from).toBe(1300)
  })

  it('H5: the same list draws, so the unusual stretches and the health stretches share the canvas', () => {
    const fills: number[] = []
    const ctx = { save: () => undefined, restore: () => undefined, beginPath: () => undefined, rect: () => undefined, clip: () => undefined, fillRect: (l: number) => { fills.push(l) }, fillStyle: '', globalAlpha: 1 }
    const u = { ctx: ctx as unknown as CanvasRenderingContext2D, bbox: { left: 0, top: 0, width: 600, height: 100 }, valToPos: (v: number) => (v - 1000) / 10 }
    const bands = [{ kind: 'anomaly' as const, series: 'a', from: 1100, to: 1200 }, ...healthBands(healthSegments([ser('a', [10, 95, 10])], T))]
    expect(drawBands(u, bands, '#f00', 1)).toBe(2)
  })
})

describe('the steps colours and the last stretch', () => {
  const GOOD_HIGH = { mode: 'absolute', steps: [{ value: null, color: 'red' }, { value: 80, color: 'green' }] }
  const GRAFANA = { mode: 'absolute', steps: [{ value: null, color: 'green' }, { value: 80, color: 'red' }] }

  it('H8: a step is judged by its colour, so a higher-is-better panel is not red at 99 and is red below its step', () => {
    const segs = healthSegments([ser('a', [99, 99, 50, 50])], GOOD_HIGH)
    expect(segs.map((s) => [s.level, s.severity])).toEqual([[1, 'ok'], [0, 'crit']])
    expect(healthBands(segs).map((b) => [b.from, b.to])).toEqual([[1120, 1240]])
    expect(healthSegments([ser('a', [10, 10, 99])], GRAFANA).map((s) => s.severity)).toEqual(['ok', 'crit'])
    expect(healthSegments([ser('a', [10, 10, 99])], { mode: 'absolute', steps: [{ value: null, color: '#12AB34' }, { value: 80, color: 'rgb(220, 30, 30)' }] }).map((s) => s.severity)).toEqual(['ok', 'crit'])
    expect(healthSegments([ser('a', [10, 75, 95])], { mode: 'absolute', steps: [{ value: null, color: 'green' }, { value: 70, color: 'orange' }, { value: 90, color: 'dark-red' }] }).map((s) => s.severity)).toEqual(['ok', 'warn', 'crit'])
    expect(severityOfColor('mystery')).toBeUndefined()
  })

  it('H8b: of two series the worse one by colour names the stretch, and worstFirst follows severity', () => {
    const segs = healthSegments([ser('good', [99, 99, 99]), ser('bad', [50, 50, 99])], GOOD_HIGH)
    expect(segs.map((s) => [s.severity, s.series])).toEqual([['crit', 'bad'], ['ok', 'good']])
    expect(worstFirst(segs).map((s) => s.severity)).toEqual(['crit'])
  })

  it('H8c: a panel that does not draw its steps is not offered the strip', () => {
    expect(healthOffered(T, [ser('a', [1, 2])], false)).toBe(false)
    expect(healthOffered(T, [ser('a', [1, 2])], true)).toBe(true)
  })

  it('H9: no stretch has zero width, also the last one and with uneven gaps, so a pick never sets a range of one instant', () => {
    const uneven: AnalysisSeries = { name: 'a', times: [1000, 1060, 1120, 1300], values: [10, 10, 95, 95] }
    for (const segs of [healthSegments([uneven], T), healthSegments([ser('a', [10, 10, 95])], T), healthSegments([ser('a', [10, 95])], T)]) {
      expect(segs.length).toBeGreaterThan(0)
      for (const s of segs) expect(s.to).toBeGreaterThan(s.from)
      for (const b of healthBands(segs)) expect(b.to).toBeGreaterThan(b.from)
    }
    expect(healthSegments([ser('a', [10, 10, 95])], T).at(-1)).toMatchObject({ from: 1120, to: 1180 })
  })
})

describe('the strip as drawn', () => {
  const segs = healthSegments([ser('a', [10, 75, 95, 10])], T)
  const html = (extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(HealthStrip, { segments: segs, title: 'CPU', ...extra }))

  it('H6: one cell per stretch with its level, no Investigate button before one is chosen, and no value in the text', () => {
    const out = html()
    expect((out.match(/data-severity="/g) ?? []).length).toBe(4)
    expect(out).toContain('data-severity="crit"')
    expect(out).not.toContain('health-investigate')
    expect(out).toContain('dashboards.analysis.health.summary')
    expect(out).not.toContain('95')
  })

  it('H7: a chosen stretch past a limit has the button, a chosen ok one does not, an empty list draws nothing', () => {
    expect(html({ selected: 2, ask: () => undefined })).toContain('data-testid="health-investigate"')
    expect(html({ selected: 0, ask: () => undefined })).not.toContain('health-investigate')
    expect(html({ selected: 2 })).not.toContain('health-investigate')
    expect(renderToStaticMarkup(createElement(HealthStrip, { segments: [], title: 'CPU' }))).toBe('')
  })
})
