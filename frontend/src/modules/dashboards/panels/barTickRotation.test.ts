import { describe, expect, it } from 'vitest'

import type { Panel } from '../model'
import { barLookOf, barModelOf, catStrideOf, cutTilted, tickAxisPx } from './distribution'

const panel = (options: Record<string, unknown>): Panel => ({ kind: 'barchart', queries: [], options }) as Panel

describe('bar chart tick rotation', () => {
  it('reads the angle and cuts it to -90..90', () => {
    expect([barLookOf(panel({})).tickRotation, barLookOf(panel({ xTickLabelRotation: 45 })).tickRotation, barLookOf(panel({ xTickLabelRotation: 200 })).tickRotation, barLookOf(panel({ xTickLabelRotation: -300 })).tickRotation]).toEqual([0, 45, 90, -90])
  })
  it('no longer says the option is ignored', () => {
    const m = barModelOf(panel({ xTickLabelRotation: 45 }), [])
    expect(m.notes.filter((n) => n.option === 'xTickLabelRotation')).toEqual([])
  })
  it('the axis is the longest name times sin plus a line, at most 96 px', () => {
    expect(tickAxisPx(['abcd'], 90)).toBe(4 * 7 + 14)
    expect(tickAxisPx(['abcd'], 0)).toBe(14)
    expect(tickAxisPx(['x'.repeat(100)], 45)).toBe(96)
    expect(tickAxisPx([], 45)).toBe(14)
  })
  it('a name past the axis is cut with an ellipsis, after xTickLabelMaxLength', () => {
    expect(cutTilted('short', null, 90)).toBe('short')
    const cut = cutTilted('y'.repeat(80), null, 90)
    expect(cut.endsWith('…')).toBe(true)
    expect([...cut].length).toBeLessThanOrEqual(12)
    expect(cutTilted('abcdefgh', 4, 90)).toBe('abc…')
  })
  it('spacing is read along the tilted name, and lying bars skip nothing', () => {
    expect(catStrideOf(true, 100, 20)).toBe(5)
    expect(catStrideOf(true, 100, 20, 30)).toBe(3)
    expect(catStrideOf(false, 100, 20, 30)).toBe(1)
  })
})
