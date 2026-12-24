import { describe, expect, it, vi } from 'vitest'

import type { AssistAnswer } from '../ai/assist'
import { exploreAiBody, exploreAsk, mayAsk, queryOf, questionGroup, readReason, type ExploreAiInput } from './exploreAi'

// Explore's AI help: one request per press, the query box's text as query A, set_query the only action, and an answer
// that holds a placeholder or another query gives no query.

const input: ExploreAiInput = {
  task: 'write_query', text: 'pods that restarted', store: 'prometheus', kind: 'timeseries', expr: '', error: '',
  range: { from: 'now-1h', to: 'now' }, names: ['up'], tries: 0, lang: 'en',
}
const answer = (over: Partial<AssistAnswer> = {}): AssistAnswer => ({
  say: 'Here it is.', actions: [{ id: 'set_query', args: { ref_id: 'A', expr: ' up == 0 ' } }], ask: [], dropped: [], tries: 1, ...over,
})

describe('Explore AI request', () => {
  it('sends the box as query A and offers set_query alone', () => {
    const body = exploreAiBody({ ...input, task: 'fix_query', expr: 'rate(x[5m', error: 'parse error' })
    expect(body.task).toBe('fix_query')
    expect(body.actions).toEqual(['set_query'])
    expect(body.panel.queries).toEqual([{ ref_id: 'A', store: 'prometheus', expr: 'rate(x[5m', hidden: false }])
    expect(body.panel.error).toBe('parse error')
    expect(body.dashboard_id).toBe('')
    expect(body.metrics).toEqual(['up'])
  })

  it('takes the query of the first set_query for A, trimmed', () => {
    expect(queryOf(answer())).toBe('up == 0')
    expect(queryOf(answer({ actions: [{ id: 'set_query', args: { ref_id: 'B', expr: 'up' } }] }))).toBeNull()
    expect(queryOf(answer({ actions: [{ id: 'set_unit', args: { unit: 'ms' } }] }))).toBeNull()
    expect(queryOf(answer({ actions: [{ id: 'set_query', args: { ref_id: 'A', expr: '   ' } }] }))).toBeNull()
    expect(queryOf(answer({ invalid: true }))).toBeNull()
  })

  it('refuses a query that holds a placeholder', () => {
    expect(queryOf(answer({ actions: [{ id: 'set_query', args: { ref_id: 'A', expr: 'up{pod="<EMAIL_1>"}' } }] }))).toBeNull()
    expect(queryOf(answer({ actions: [{ id: 'set_query', args: { ref_id: 'A', expr: 'up{pod="<REDACTED:token>"}' } }] }))).toBeNull()
  })

  it('makes one request per press', async () => {
    const post = vi.fn(async () => answer())
    const r = await exploreAsk(post, input)
    expect(post).toHaveBeenCalledTimes(1)
    expect(r).toMatchObject({ expr: 'up == 0', say: 'Here it is.', tries: 1, unreadable: false })
  })

  it('stops at the third applied proposal', () => {
    expect([0, 1, 2, 3].map(mayAsk)).toEqual([true, true, true, false])
  })

  it('reads the reason of a failed run', () => {
    expect(readReason(undefined)).toBe('')
    expect(readReason({ response: { data: { detail: 'bad query' } } })).toBe('bad query')
    expect(readReason(new Error('boom'))).toBe('boom')
  })

  it('names the group of fixed questions of a store', () => {
    expect(['prometheus', 'loki', 'victorialogs', 'tempo'].map((s) => questionGroup(s as never))).toEqual(['metrics', 'logs', 'logs', 'traces'])
  })
})
