import { describe, expect, it } from 'vitest'

import type { Panel } from './model'
import type { PanelResult } from './panels/common'
import { alarmOf, stepIndex } from './alarm'

const thresholds = { mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 70, color: 'state-warn' }, { value: 90, color: 'state-crit' }] }

const panel = (extra: Partial<Panel> = {}): Panel => ({ kind: 'stat', title: 'CPU', fieldDefaults: { thresholds }, ...extra })

const result = (...series: (number | null)[][]): PanelResult => ({
  frames: series.map((values, i) => ({ refId: 'A', name: `s${i}`, labels: {}, times: values.map((_, j) => j), values })),
  moreSeries: 0, logs: [], logsTruncated: false,
})

describe('the alarm-only view', () => {
  it('finds the step a value stands in', () => {
    expect(stepIndex(10, thresholds)).toBe(0)
    expect(stepIndex(70, thresholds)).toBe(1)
    expect(stepIndex(95, thresholds)).toBe(2)
    expect(stepIndex(null, thresholds)).toBe(-1)
    expect(stepIndex(5, undefined)).toBe(-1)
    expect(stepIndex(0.8, { mode: 'percentage', steps: thresholds.steps }, 0, 1)).toBe(1)
  })

  it('says on when a series is past the base step, by the last value', () => {
    expect(alarmOf(panel(), result([10, 20, 75]))).toBe('on')
    expect(alarmOf(panel(), result([95, 20, 10]))).toBe('off')
    expect(alarmOf(panel(), result([10], [91]))).toBe('on')
  })

  it('says off for a panel with no steps, no series or no value, and unknown with no answer', () => {
    expect(alarmOf({ kind: 'stat', title: 'x' }, result([99]))).toBe('off')
    expect(alarmOf(panel(), result())).toBe('off')
    expect(alarmOf(panel(), result([null, null]))).toBe('off')
    expect(alarmOf(panel(), null)).toBe('unknown')
  })

  it('reads the panel calc', () => {
    const max = panel({ options: { reduceOptions: { calcs: ['max'] } } })
    expect(alarmOf(max, result([95, 20, 10]))).toBe('on')
  })
})
