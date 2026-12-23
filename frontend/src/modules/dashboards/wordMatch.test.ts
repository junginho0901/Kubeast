import { describe, expect, it } from 'vitest'

import { wordMatch } from './wordMatch'

describe('wordMatch', () => {
  it('matches a run of letters as before, in any case', () => {
    expect(wordMatch('kube-state-metrics', 'STATE')).toBe(true)
    expect(wordMatch('kube-state-metrics', 'state-m')).toBe(true)
  })
  it('matches words that are all there, in any order, when the whole is not', () => {
    expect(wordMatch('payments api prod', 'prod payments')).toBe(true)
    expect(wordMatch('payments api prod', 'prod billing')).toBe(false)
  })
  it('matches everything for a blank text', () => {
    expect(wordMatch('x', '   ')).toBe(true)
  })
})
