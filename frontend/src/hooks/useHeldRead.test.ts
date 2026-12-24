import { describe, expect, it } from 'vitest'
import { failureSinceOf } from './useHeldRead'

// A failure's first time is kept while it goes on, cleared by a read that works, and is its own for another read.

describe('failureSinceOf', () => {
  const none = { key: undefined, since: null }
  it('keeps the first time while the same read keeps failing', () => {
    const first = failureSinceOf(none, 'a', true, 1000)
    expect(failureSinceOf(first, 'a', true, 5000).since).toBe(1000)
  })
  it('is the new read\'s own when the key changes while both fail', () => {
    const first = failureSinceOf(none, 'a', true, 1000)
    expect(failureSinceOf(first, 'b', true, 5000).since).toBe(5000)
  })
  it('is cleared by a read that works', () => {
    const first = failureSinceOf(none, 'a', true, 1000)
    expect(failureSinceOf(first, 'a', false, 6000).since).toBeNull()
  })
})
