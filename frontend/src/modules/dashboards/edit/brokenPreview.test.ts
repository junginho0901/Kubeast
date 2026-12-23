import { describe, expect, it } from 'vitest'

import { panelState } from '../panelState'
import { brokenPreviewError, isBrokenPreview } from './brokenPreview'

// The panel editor's AI help starts a fix by itself and is told the server's reason only for a preview in a broken state.
// A query the metrics store stopped (422) is such a state: "Fix with AI" on its panel must start the fix.

describe('a broken preview in the panel editor', () => {
  it.each(['failed', 'refused', 'limited', 'too_heavy', 'refresh_failed', 'no_data'] as const)('counts %s as broken', (state) => {
    expect(isBrokenPreview({ state })).toBe(true)
  })

  it.each(['shown', 'loading', 'cancelled', 'no_prometheus', 'no_store', 'out_of_scope', 'text'] as const)('does not count %s', (state) => {
    expect(isBrokenPreview({ state })).toBe(false)
  })

  it('has no preview, no broken state', () => {
    expect(isBrokenPreview(null)).toBe(false)
  })

  it('tells the AI the server reason of a query the store stopped, so the fix starts with it', () => {
    const read = { error: { response: { status: 422, data: { detail: 'the metrics store stopped this query at its limit' } } } }
    const state = panelState(read as never)
    expect(state).toBe('too_heavy')
    expect(isBrokenPreview({ state })).toBe(true)
    expect(brokenPreviewError({ state, reason: 'the metrics store stopped this query at its limit' })).toBe('the metrics store stopped this query at its limit')
    expect(brokenPreviewError({ state: 'too_heavy' })).toBe('too_heavy')
  })

  it('passes no error for an empty answer, which has its own flag', () => {
    expect(brokenPreviewError({ state: 'no_data', reason: 'x' })).toBe('')
    expect(brokenPreviewError(null)).toBe('')
  })
})
