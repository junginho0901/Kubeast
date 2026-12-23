import { describe, expect, it } from 'vitest'

import { estimateBytes, estimateNotServed } from './logEstimate'

describe('the log size estimate', () => {
  it('writes a size in the unit people read', () => {
    expect(estimateBytes(512)).toBe('512 B')
    expect(estimateBytes(1536)).toBe('1.5 KB')
    expect(estimateBytes(5 * 1024 ** 3)).toBe('5.0 GB')
  })
  it('hides itself only on a 404', () => {
    expect(estimateNotServed({ response: { status: 404 } })).toBe(true)
    expect(estimateNotServed({ response: { status: 500 } })).toBe(false)
    expect(estimateNotServed(null)).toBe(false)
  })
})
