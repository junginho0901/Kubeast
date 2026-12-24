import { describe, expect, it } from 'vitest'

import { NARROW_MIN_ROWS, narrowRows } from './layout'

// The one-column grid of a narrow screen: a panel takes at least NARROW_MIN_ROWS rows, more when its layout height is more.
describe('the narrow screen', () => {
  it('gives a short panel the least rows and a tall one its own', () => {
    expect(narrowRows(2)).toBe(NARROW_MIN_ROWS)
    expect(narrowRows(NARROW_MIN_ROWS)).toBe(NARROW_MIN_ROWS)
    expect(narrowRows(12)).toBe(12)
    expect(narrowRows(8.4)).toBe(8)
  })
})
