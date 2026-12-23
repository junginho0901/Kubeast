import { describe, expect, it } from 'vitest'

import { panelRequests, type PanelContext } from '../queries'
import { thresholdToken } from '../format'
import { DEFAULT_STAT_THRESHOLDS, DIGIT_EM, figureColour, fittedPx, STAT_FIT_MIN_PX, sparkPoints, statUnitPx, statValuePx, STAT_MIN_PX } from './statLayout'

describe('statValuePx', () => {
  // the panel's cell: n lines of 30px and 8px between them; its tile is the cell less the title line and the padding (50px)
  const cell = (lines: number) => lines * 30 + (lines - 1) * 8
  // the digits' height (Inter's, 0.73 em) is what the 40 % is of, not the line box
  it.each([4, 5, 6, 8])('has digits at least 40 percent of the cell height of a stat %i lines high, sparkline or not', (lines) => {
    const panel = cell(lines)
    const px = statValuePx({ width: 1000, height: panel - 50 }, 4, panel)
    expect(px * DIGIT_EM).toBeGreaterThanOrEqual(panel * 0.4 - 0.5)
  })

  it('keeps the value inside its tile, in a small cell too', () => {
    for (const lines of [2, 3, 4, 8]) {
      const panel = cell(lines)
      expect(statValuePx({ width: 340, height: panel - 50 }, 4, panel)).toBeLessThanOrEqual(Math.max(STAT_MIN_PX, Math.round((panel - 50) * 0.85)))
    }
  })

  it('grows with the box and shrinks to the width a long value leaves', () => {
    const small = statValuePx({ width: 200, height: 80 }, 4, 130)
    const big = statValuePx({ width: 400, height: 160 }, 4, 210)
    expect(big).toBeGreaterThan(small)
    expect(statValuePx({ width: 200, height: 160 }, 12, 210)).toBeLessThan(statValuePx({ width: 200, height: 160 }, 3, 210))
  })

  it('never falls below 24px, and says 24px of a box not measured yet', () => {
    expect(statValuePx({ width: 60, height: 30 }, 20, 80)).toBe(STAT_MIN_PX)
    expect(statValuePx({ width: 0, height: 0 }, 3)).toBe(STAT_MIN_PX)
  })

  it('takes the default thresholds\' base step, green, where a panel names none', () => {
    expect(thresholdToken(42, DEFAULT_STAT_THRESHOLDS)).toBe('state-ok')
    expect(thresholdToken(0, DEFAULT_STAT_THRESHOLDS)).toBe('state-ok')
  })

  it('sets the unit small beside the value', () => {
    expect(statUnitPx(60)).toBe(24)
    expect(statUnitPx(24)).toBe(12)
  })
})

describe('sparkPoints', () => {
  it('keeps at most one point per pixel of the box, the last one included', () => {
    const values = Array.from({ length: 1000 }, (_, i) => i)
    const out = sparkPoints(values, 100)
    expect(out.length).toBeLessThanOrEqual(101)
    expect(out[out.length - 1]).toEqual([999, 999])
  })

  it('leaves out an unread point', () => {
    expect(sparkPoints([1, null, 3], 300).map((p) => p[0])).toEqual([0, 2])
  })
})

describe('a stat reads a range, as many points as its box is wide', () => {
  const TO = Date.UTC(2026, 11, 3, 6, 0, 0)
  const ctx = (widthPx: number): PanelContext => ({ cluster: 'c', fromMs: TO - 6 * 3_600_000, toMs: TO, widthPx, scope: { variables: [], fromMs: TO - 6 * 3_600_000, toMs: TO }, utcOffsetSec: 0 })

  it('keeps to the box\'s width when an imported panel asks for more points, a LogQL stat too', () => {
    const asked = { ext: { maxDataPoints: 1000 } }
    const [prom] = panelRequests({ kind: 'stat', title: 's', ...asked, queries: [{ refId: 'A', expr: 'up' }] }, ctx(200))
    const [loki] = panelRequests({ kind: 'stat', title: 's', ...asked, queries: [{ refId: 'A', store: 'loki', expr: 'count_over_time({app="web"}[5m])' }] }, { ...ctx(200), logStore: 'loki' })
    for (const r of [prom, loki]) {
      if (r.kind !== 'prometheus' && r.kind !== 'logMetric') throw new Error('a range read expected')
      expect((r.end - r.start) / r.step).toBeLessThanOrEqual(200)
    }
  })

  it.each([120, 300, 640])('at %i px the step leaves no more points than pixels', (width) => {
    const [r] = panelRequests({ kind: 'stat', title: 's', queries: [{ refId: 'A', expr: 'up' }] }, ctx(width))
    if (r.kind !== 'prometheus') throw new Error('prometheus expected')
    expect(r.instant).toBe(false)
    expect((r.end - r.start) / r.step).toBeLessThanOrEqual(width)
  })
})

describe('figureColour', () => {
  it('is the token from 24px and two fifths ink below it', () => {
    expect(figureColour('var(--color-state-crit)', STAT_MIN_PX)).toBe('var(--color-state-crit)')
    expect(figureColour('var(--color-state-crit)', STAT_MIN_PX - 1)).toBe('color-mix(in srgb, var(--color-state-crit) 60%, var(--color-ink))')
  })
})

describe('fittedPx', () => {
  it('leaves a figure that fits as it is', () => {
    expect(fittedPx(105, 160, 172)).toBe(105)
    expect(fittedPx(105, 172, 172)).toBe(105)
    expect(fittedPx(105, 900, 0)).toBe(105)
  })
  it('scales a figure that does not fit, whatever its value, unit and tile', () => {
    // natural width of a figure grows with its font size: the answer must fit its room unless it is at the floor
    for (const ems of [0.7, 1.7, 3, 4.8, 7]) {
      for (const room of [60, 100, 172, 400]) {
        const px = 105
        const next = fittedPx(px, ems * px, room)
        if (next > STAT_FIT_MIN_PX) expect(ems * next).toBeLessThanOrEqual(room)
        expect(next).toBeGreaterThanOrEqual(STAT_FIT_MIN_PX)
      }
    }
  })
  it('always moves down, so a measure after it ends', () => {
    expect(fittedPx(30, 101, 100)).toBe(29)
    expect(fittedPx(13, 500, 100)).toBe(STAT_FIT_MIN_PX)
  })
})
