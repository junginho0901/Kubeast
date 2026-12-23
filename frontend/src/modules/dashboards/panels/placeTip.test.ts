import { describe, expect, it } from 'vitest'

import { placeTip, TIP_EDGE, TIP_OFFSET } from './pointerMath'

const VIEW = { width: 1000, height: 800 }
const BOX = { width: 200, height: 100 }

describe('placeTip: a tooltip beside the pointer, on the window', () => {
  it('goes up and to the right of the pointer first', () => {
    expect(placeTip({ x: 400, y: 400 }, BOX, VIEW)).toEqual({ left: 400 + TIP_OFFSET, top: 400 - TIP_OFFSET - BOX.height })
  })

  it('goes to the left of the pointer past the right edge', () => {
    expect(placeTip({ x: 950, y: 400 }, BOX, VIEW)).toEqual({ left: 950 - TIP_OFFSET - BOX.width, top: 400 - TIP_OFFSET - BOX.height })
  })

  it('goes below the pointer past the top', () => {
    expect(placeTip({ x: 400, y: 20 }, BOX, VIEW)).toEqual({ left: 400 + TIP_OFFSET, top: 20 + TIP_OFFSET })
  })

  it('takes both turns in the top right corner, and leaves the pointer uncovered', () => {
    const at = placeTip({ x: 990, y: 10 }, BOX, VIEW)
    expect(at).toEqual({ left: 990 - TIP_OFFSET - BOX.width, top: 10 + TIP_OFFSET })
  })

  it('goes below and to the left in the bottom right corner when the box would not fit above', () => {
    const at = placeTip({ x: 995, y: 790 }, { width: 200, height: 790 }, VIEW)
    expect(at.left).toBe(995 - TIP_OFFSET - 200)
    expect(at.top).toBeGreaterThanOrEqual(TIP_EDGE)
    expect(at.top + 790).toBeLessThanOrEqual(VIEW.height - TIP_EDGE)
  })

  it('is pushed in to keep the edge gap when neither side holds the box', () => {
    const narrow = { width: 300, height: 200 }
    const at = placeTip({ x: 150, y: 100 }, { width: 280, height: 150 }, narrow)
    expect(at.left).toBeGreaterThanOrEqual(TIP_EDGE)
    expect(at.left + 280).toBeLessThanOrEqual(narrow.width - TIP_EDGE)
    expect(at.top).toBeGreaterThanOrEqual(TIP_EDGE)
    expect(at.top + 150).toBeLessThanOrEqual(narrow.height - TIP_EDGE)
  })

  it('a box larger than the window starts at the edge gap', () => {
    expect(placeTip({ x: 100, y: 100 }, { width: 5000, height: 5000 }, { width: 300, height: 300 })).toEqual({ left: TIP_EDGE, top: TIP_EDGE })
  })

  it('a pointer on the left edge keeps the box inside', () => {
    const at = placeTip({ x: 0, y: 400 }, BOX, VIEW)
    expect(at.left).toBe(TIP_OFFSET)
    expect(at.left).toBeGreaterThanOrEqual(TIP_EDGE)
  })
})
