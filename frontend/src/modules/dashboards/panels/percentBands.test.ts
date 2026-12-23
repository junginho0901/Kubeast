import { describe, expect, it } from 'vitest'

import type { Thresholds } from '../model'
import { percentBands } from './seriesDraw'

// Percentage steps are read against the field's min and max, and where it sets none against the min and max of all the
// series drawn (Grafana's standard options). The time series and the trend panel draw their bands from this one function.

const pct: Thresholds = { mode: 'percentage', steps: [{ value: null, color: 'state-ok' }, { value: 80, color: 'state-crit' }] }
const abs: Thresholds = { mode: 'absolute', steps: [{ value: null, color: 'state-ok' }, { value: 80, color: 'state-crit' }] }

describe('percentBands', () => {
  it('reads the steps against the data when the field has no min or max', () => {
    const bands = percentBands(pct, null, null, { min: 10, max: 30 })
    expect(bands.map((b) => [b.from, b.to])).toEqual([[null, 26], [26, null]])
  })

  it('takes the side the field sets and the data for the other', () => {
    expect(percentBands(pct, 0, null, { min: 10, max: 30 })[1].from).toBe(24)
    expect(percentBands(pct, 0, 100, { min: 10, max: 30 })[1].from).toBe(80)
    expect(percentBands(pct, null, 50, { min: 10, max: 30 })[1].from).toBe(42)
  })

  it('has no step to place where there is no data and no min or max, and leaves absolute steps as they are', () => {
    expect(percentBands(pct, null, null, null)[1]).toBeUndefined()
    expect(percentBands(pct, null, null, { min: Infinity, max: -Infinity })[1]).toBeUndefined()
    expect(percentBands(abs, null, null, { min: 10, max: 30 })[1].from).toBe(80)
  })
})
