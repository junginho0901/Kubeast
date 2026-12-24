import { describe, expect, it } from 'vitest'

import { dragWindow, windowShare } from './rangeDrag'

const HOUR = 3_600_000
const from = Date.UTC(2026, 0, 1, 0, 0, 0)

describe('dragWindow', () => {
  it('maps a drag over the strip to whole seconds of the range, in either direction', () => {
    expect(dragWindow(from, from + HOUR, 250, 500, 1000)).toEqual({ fromMs: from + HOUR / 4, toMs: from + HOUR / 2 })
    expect(dragWindow(from, from + HOUR, 500, 250, 1000)).toEqual({ fromMs: from + HOUR / 4, toMs: from + HOUR / 2 })
  })
  it('holds a drag that leaves the strip inside it', () => {
    expect(dragWindow(from, from + HOUR, -80, 5000, 1000)).toEqual({ fromMs: from, toMs: from + HOUR })
  })
  it('is no window for a click, a narrow shake, an empty strip or a range that is no range', () => {
    expect(dragWindow(from, from + HOUR, 300, 300, 1000)).toBeNull()
    expect(dragWindow(from, from + HOUR, 300, 305, 1000)).toBeNull()
    expect(dragWindow(from, from + HOUR, 0, 500, 0)).toBeNull()
    expect(dragWindow(from, from, 0, 500, 1000)).toBeNull()
    expect(dragWindow(from, from + 500, 0, 1000, 1000)).toBeNull()
  })
})

describe('windowShare', () => {
  it('places a window as a share of the strip and clips it to the strip', () => {
    expect(windowShare(from, from + HOUR, { fromMs: from + HOUR / 4, toMs: from + HOUR / 2 })).toEqual({ left: 0.25, width: 0.25 })
    expect(windowShare(from, from + HOUR, { fromMs: from - HOUR, toMs: from + HOUR / 2 })).toEqual({ left: 0, width: 0.5 })
    expect(windowShare(from, from + HOUR, { fromMs: from + 2 * HOUR, toMs: from + 3 * HOUR })).toBeNull()
  })
})
