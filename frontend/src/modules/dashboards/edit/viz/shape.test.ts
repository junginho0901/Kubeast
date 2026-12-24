import { describe, expect, it } from 'vitest'

import type { PanelResult } from '../../panels/common'
import { shapeOfResult, suggestionsFor } from './shape'

const result = (over: Partial<PanelResult>): PanelResult => ({ frames: [], moreSeries: 0, logs: [], logsTruncated: false, ...over })
const frame = (values: (number | null)[]) => ({ name: 'a', labels: {}, times: values.map((_, i) => i), values }) as unknown as PanelResult['frames'][number]

describe('suggestions from an answer already read', () => {
  it('knows nothing before an answer', () => {
    expect(shapeOfResult(null)).toBeNull()
    expect(suggestionsFor(null)).toEqual([])
  })
  it('suggests a line for one series over time and a number for one value', () => {
    expect(suggestionsFor(result({ frames: [frame([1, 2, 3])] }))[0].kind).toBe('timeseries')
    expect(suggestionsFor(result({ frames: [frame([0.4])] }), { instant: true })[0].kind).toBe('gauge')
    expect(suggestionsFor(result({ frames: [frame([4200])] }), { instant: true })[0].kind).toBe('stat')
  })
  it('suggests lines for log lines and offers a table for many series', () => {
    const logs = [{ time: 1, line: 'x', labels: {} }] as unknown as PanelResult['logs']
    expect(suggestionsFor(result({ logs }))[0].kind).toBe('logs')
    const many = Array.from({ length: 20 }, () => frame([1, 2, 3]))
    expect(suggestionsFor(result({ frames: many }))[0].kind).toBe('table')
  })
})
