import { describe, expect, it } from 'vitest'

import { bridgeGaps, drawThresholdBands, seriesAtPointer, stackData, thresholdBands, tooltipRows, type BandCanvas } from './seriesDraw'

describe('the series under the pointer', () => {
  const lines = [[1, 10], [5, 20], [9, null]]
  it('is, with no stacking, the one whose value is nearest the pointer', () => {
    expect(seriesAtPointer(0, 4, lines, new Set(), 'none')).toBe(1)
    expect(seriesAtPointer(0, 8, lines, new Set(), 'none')).toBe(2)
    expect(seriesAtPointer(0, 0, lines, new Set(), 'none')).toBe(0)
  })
  it('leaves out a hidden series and a missing value, and is none without a y or a value', () => {
    expect(seriesAtPointer(0, 8, lines, new Set([2]), 'none')).toBe(1)
    expect(seriesAtPointer(1, 20, lines, new Set(), 'none')).toBe(1)
    expect(seriesAtPointer(1, 30, [[null, null]], new Set(), 'none')).toBeNull()
    expect(seriesAtPointer(0, null, lines, new Set(), 'none')).toBeNull()
  })
  it('is, stacked, the one whose band holds the pointer: from the sum before it up to its own', () => {
    const stacked = [[1, 1], [4, 4], [9, 9]]
    expect(seriesAtPointer(0, 0.5, stacked, new Set(), 'normal')).toBe(0)
    expect(seriesAtPointer(0, 3, stacked, new Set(), 'normal')).toBe(1)
    expect(seriesAtPointer(0, 6, stacked, new Set(), 'normal')).toBe(2)
    // above the top and below zero hold none
    expect(seriesAtPointer(0, 12, stacked, new Set(), 'normal')).toBeNull()
    expect(seriesAtPointer(0, -1, stacked, new Set(), 'percent')).toBeNull()
  })
  it('skips a hidden series in a stack, the one above taking its band', () => {
    const stacked = [[1], [null], [9]]
    expect(seriesAtPointer(0, 5, stacked, new Set([1]), 'normal')).toBe(2)
  })
})

describe('stacking', () => {
  const series = [[1, 2, null], [3, null, null], [5, 5, null]]

  it('adds each series onto the ones before it, a missing value counting as 0 where another series has one', () => {
    expect(stackData(series, 'normal')).toEqual([[1, 2, null], [4, 2, null], [9, 7, null]])
  })

  it('keeps a column no series has a value in as a gap', () => {
    expect(stackData(series, 'normal').every((row) => row[2] === null)).toBe(true)
  })

  it('draws shares of the column total from 0 to 100 in percent mode', () => {
    const out = stackData([[1, 0], [3, 0]], 'percent')
    expect(out[0]).toEqual([25, 0])
    expect(out[1]).toEqual([100, 0])
  })

  it('leaves a hidden series out of the stack, so the others close up', () => {
    expect(stackData(series, 'normal', new Set([1]))).toEqual([[1, 2, null], [null, null, null], [6, 7, null]])
  })

  it('hands the series back untouched when nothing is stacked', () => {
    expect(stackData(series, 'none')).toBe(series)
  })
})

describe('joining holes', () => {
  const times = [0, 10, 20, 30, 40, 50]

  it('bridges a hole shorter than the gap and leaves a longer one a break', () => {
    const out = bridgeGaps(times, [1, null, 3, null, null, 6], 25)
    expect(out[1]).toBe(2)
    expect(out[3]).toBeNull()
    expect(out[4]).toBeNull()
  })

  it('joins a hole exactly as long as the gap, and never reaches past the first or last value', () => {
    const out = bridgeGaps(times, [null, 1, null, 3, null, null], 20)
    expect(out[0]).toBeNull()
    expect(out[2]).toBe(2)
    expect(out[5]).toBeNull()
  })

  it('does not change the series it was given', () => {
    const row = [1, null, 3]
    bridgeGaps([0, 1, 2], row, 5)
    expect(row).toEqual([1, null, 3])
  })
})

describe('the tooltip rows', () => {
  const rows = [{ i: 0, v: 3 }, { i: 1, v: 0 }, { i: 2, v: 9 }]
  const ask = { mode: 'multi' as const, sort: 'desc' as const, hideZeros: false, y: null }

  it('lists all series highest first by default', () => {
    expect(tooltipRows(rows, ask).map((r) => r.i)).toEqual([2, 0, 1])
  })

  it('orders ascending, or as drawn', () => {
    expect(tooltipRows(rows, { ...ask, sort: 'asc' }).map((r) => r.i)).toEqual([1, 0, 2])
    expect(tooltipRows(rows, { ...ask, sort: 'none' }).map((r) => r.i)).toEqual([0, 1, 2])
  })

  it('drops the zeros when asked', () => {
    expect(tooltipRows(rows, { ...ask, hideZeros: true }).map((r) => r.i)).toEqual([2, 0])
  })

  it('shows the one series nearest the pointer in single mode, the highest where the pointer has no height', () => {
    expect(tooltipRows(rows, { ...ask, mode: 'single', y: 2.5 }).map((r) => r.i)).toEqual([0])
    expect(tooltipRows(rows, { ...ask, mode: 'single' }).map((r) => r.i)).toEqual([2])
  })

  it('lists nothing for a hidden tooltip', () => {
    expect(tooltipRows(rows, { ...ask, mode: 'none' })).toEqual([])
  })
})

describe('threshold bands', () => {
  const t = { mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 70, color: 'state-warn' }, { value: 90, color: 'state-crit' }] }

  it('cuts the range at each step, open below the first and above the last', () => {
    expect(thresholdBands(t, null, null)).toEqual([
      { from: null, to: 70, token: 'state-ok' }, { from: 70, to: 90, token: 'state-warn' }, { from: 90, to: null, token: 'state-crit' },
    ])
  })

  it('reads percentage steps against the min and max, and leaves them out where those are not known', () => {
    const p = { mode: 'percentage', steps: [{ color: 'state-ok' }, { value: 50, color: 'state-crit' }] }
    expect(thresholdBands(p, 0, 200)[1]).toEqual({ from: 100, to: null, token: 'state-crit' })
    expect(thresholdBands(p, null, null)).toEqual([{ from: null, to: null, token: 'state-ok' }])
  })
})

describe('drawing thresholds', () => {
  const calls: string[] = []
  const ctx = {
    save: () => calls.push('save'), restore: () => calls.push('restore'), beginPath: () => undefined, rect: () => undefined, clip: () => undefined,
    moveTo: (x: number, y: number) => calls.push(`move ${x},${y}`), lineTo: () => undefined, stroke: () => calls.push('stroke'),
    fillRect: (_x: number, y: number, _w: number, h: number) => calls.push(`fill ${y},${h}`), setLineDash: () => undefined,
    fillStyle: '', strokeStyle: '', lineWidth: 1, globalAlpha: 1,
  }
  const canvas: BandCanvas = { ctx, bbox: { left: 0, top: 0, width: 100, height: 100 } }
  const bands = thresholdBands({ mode: 'absolute', steps: [{ color: 'state-ok' }, { value: 70, color: 'state-crit' }] }, null, null)
  // a y of 0 is the bottom (100px), a y of 100 the top
  const yPos = (v: number) => 100 - v

  it('draws a line at each step and a region for each band by style', () => {
    calls.length = 0
    expect(drawThresholdBands(canvas, bands, 'line', yPos, () => 'red', 1)).toBe(1)
    expect(calls).toContain('move 0,30')
    calls.length = 0
    expect(drawThresholdBands(canvas, bands, 'area', yPos, () => 'red', 1)).toBe(2)
    expect(calls).toContain('fill 30,70')
    expect(calls).toContain('fill 0,30')
    calls.length = 0
    expect(drawThresholdBands(canvas, bands, 'line+area', yPos, () => 'red', 1)).toBe(3)
  })

  it('draws nothing for off', () => {
    expect(drawThresholdBands(canvas, bands, 'off', yPos, () => 'red', 1)).toBe(0)
  })
})
