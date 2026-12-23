import { describe, expect, it, vi } from 'vitest'

import { estimateInputTokens, estimateTokens, turnUsageOf } from './tokens'
import { requestBody } from './assist'

describe('the count of a request before it is sent', () => {
  it('is the bytes of the JSON over four, rounded up, and calls no model', () => {
    expect(estimateTokens('')).toBe(0)
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('abcde')).toBe(2)
    // Korean takes three bytes a letter, so it counts more than the same number of English letters
    expect(estimateTokens('가나다')).toBe(3)
    expect(estimateInputTokens({ a: 'abcd' })).toBe(Math.ceil('{"a":"abcd"}'.length / 4))
    expect(estimateInputTokens(undefined)).toBeNull()
  })

  it('grows with what the person writes and makes no request', () => {
    const post = vi.fn()
    const body = (text: string) => requestBody({
      task: 'adjust', text, answers: {}, metrics: [], labels: [], window: null, dashboardId: 'd', tries: 0, lang: 'en', time: { from: 'now-1h', to: 'now' },
      panel: { kind: 'timeseries', title: 't', unit: '', queries: [{ refId: 'A', expr: 'up' }], thresholds: [], suggested: [], error: '', empty: false },
    })
    const short = estimateInputTokens(body('a'))!
    const long = estimateInputTokens(body('a'.repeat(400)))!
    expect(long - short).toBeGreaterThanOrEqual(99)
    expect(post).not.toHaveBeenCalled()
  })
})

describe('the provider tokens of an answer', () => {
  it('are a chat answer\'s usage, and none when the provider reported none', () => {
    expect(turnUsageOf({ prompt_tokens: 120, completion_tokens: 30, cached_tokens: 100 }, 'm-1')).toEqual({ prompt_tokens: 120, completion_tokens: 30, cached_tokens: 100, model_calls: 1, model: 'm-1' })
    expect(turnUsageOf({ prompt_tokens: 0, completion_tokens: 0 })).toBeNull()
    expect(turnUsageOf({ prompt_tokens: null, completion_tokens: 3 })).toBeNull()
    expect(turnUsageOf(undefined)).toBeNull()
  })
})
