import { describe, expect, it } from 'vitest'
import { kindGapsText } from './kindGaps'

describe('the kinds a list could not show, in a summary the chat cuts at 300 characters', () => {
  const long = Array.from({ length: 12 }, (_, i) => `VeryLongPolicyKindName${i} (group.example.com)`)

  it('counts both before naming either, so a long refused list does not hide the failed ones', () => {
    const said = `Gateway policies: 3${kindGapsText(long, ['Thing', 'Other'])}`.slice(0, 300)
    expect(said).toContain('not read: 2 failed to load, 12 without permission')
  })

  it('names one list alone as before, and nothing when there is none', () => {
    expect(kindGapsText(['A'], [])).toBe(' · kinds without permission to view: A')
    expect(kindGapsText([], ['B'])).toBe(' · kinds that could not be loaded: B')
    expect(kindGapsText([], [])).toBe('')
  })
})
