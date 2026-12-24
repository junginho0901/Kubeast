import { describe, expect, it } from 'vitest'
import { usageTone } from './podUsage'

describe('usageTone', () => {
  it('colours from 60% and 80% of the limit, and not without one', () => {
    expect(usageTone(null)).toBe('text-fg-neutral')
    expect(usageTone(59.9)).toBe('text-fg-neutral')
    expect(usageTone(60)).toBe('text-fg-warning')
    expect(usageTone(80)).toBe('text-fg-critical')
  })
})
