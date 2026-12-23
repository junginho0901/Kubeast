import { describe, expect, it } from 'vitest'

import { columnCentre, columnMiddleSec, columnOfSec, snapToColumn } from './heatmapSelect'
import { cursorFromEvent, fractionOf } from './useSharedCursor'

// the range 1000 s to 1240 s, columns every 60 s
const from = 1_000_000
const to = 1_240_000
const times = [1000, 1060, 1120, 1180]
const graph = (sec: number | null, buttons?: number) => ({ cursor: { sync: { values: [sec, null] }, ...(buttons === undefined ? {} : { event: { buttons } }) } })

describe('the cursor a heatmap shares with the other graphs', () => {
  it('takes a graph moving over it to the place of that time, and none for a graph off its plot or another range', () => {
    expect(cursorFromEvent('mousemove', graph(1060), from, to)).toBeCloseTo(0.25)
    expect(cursorFromEvent('mousemove', graph(null), from, to)).toBeNull()
    expect(cursorFromEvent('mousemove', graph(5000), from, to)).toBeNull()
  })
  it('leaves alone an event of another kind and one from a panel whose pointer is held down', () => {
    expect(cursorFromEvent('click', graph(1060), from, to)).toBeUndefined()
    expect(cursorFromEvent('mousemove', graph(1060, 1), from, to)).toBeUndefined()
    expect(cursorFromEvent('mousemove', graph(1060, 0), from, to)).toBeCloseTo(0.25)
  })
  it('finds the column of a time and the time of a column, and puts the line at the column middle', () => {
    expect(columnOfSec(times, 1000)).toBe(0)
    expect(columnOfSec(times, 1119)).toBe(1)
    expect(columnOfSec(times, 1239)).toBe(3)
    expect(columnOfSec(times, 999)).toBeNull()
    expect(columnOfSec(times, 1240)).toBeNull()
    expect(columnOfSec(times, null)).toBeNull()
    expect(columnMiddleSec(times, 1)).toBe(1090)
    expect(columnMiddleSec(times, 3)).toBe(1210)
    expect(fractionOf(columnMiddleSec(times, 0), from, to)).toBeCloseTo(30 / 240)
    expect(columnCentre(1, 4)).toBe(0.375)
  })
  it('snaps the shared cursor to the middle of its column: one value for every place inside it, none off the columns', () => {
    const snap = snapToColumn(times, from, to)
    const at = (sec: number) => snap((sec * 1000 - from) / (to - from))
    expect(at(1061)).toBe(at(1119))
    expect(at(1061)).toBeCloseTo((1090 * 1000 - from) / (to - from))
    expect(at(1121)).not.toBe(at(1119))
    expect(at(999)).toBeNull()
    expect(snap(null)).toBeNull()
  })
})
