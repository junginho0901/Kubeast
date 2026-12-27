import { describe, expect, it, vi } from 'vitest'

import type { AssistAnswer } from '../ai/assist'
import { attributeNamesFor, exploreAiBody, exploreAsk, mayAsk, queryOf, questionGroup, readReason, type ExploreAiInput } from './exploreAi'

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
  it('sends the box as query A and offers the query and the time range', () => {
    const body = exploreAiBody({ ...input, task: 'fix_query', expr: 'rate(x[5m', error: 'parse error' })
    expect(body.task).toBe('fix_query')
    expect(body.actions).toEqual(['set_query', 'set_time_range'])
    expect(body.panel.queries).toEqual([{ ref_id: 'A', store: 'prometheus', expr: 'rate(x[5m', hidden: false }])
    expect(body.panel.error).toBe('parse error')
    expect(body.dashboard_id).toBe('')
    expect(body.metrics).toEqual(['up'])
    expect(body.labels).toEqual([])
  })

  it.each(['loki', 'victorialogs', 'tempo'] as const)('sends a %s store\'s own names and no metric name', (store) => {
    const body = exploreAiBody({ ...input, store, names: [], labels: ['k8s_namespace_name', 'app'] })
    expect(body.panel.queries[0].store).toBe(store)
    expect(body.metrics).toEqual([])
    expect(body.labels).toEqual(['k8s_namespace_name', 'app'])
  })

  it('ranks the names by the question, keeps 100, and sends none when they cannot be read', async () => {
    const many = [...Array.from({ length: 150 }, (_, i) => `a${i}`), 'k8s_namespace_name']
    const names = await attributeNamesFor({ suggest: vi.fn(), attributeNames: async () => many }, 'pods of the alpha namespace')
    expect(names.names).toHaveLength(100)
    expect(names.names[0]).toBe('k8s_namespace_name')
    expect(await attributeNamesFor({ suggest: vi.fn(), attributeNames: async () => { throw new Error('refused') } }, 'x')).toEqual({ names: [], failed: 'refused', cut: true })
    expect(await attributeNamesFor({ suggest: vi.fn() }, 'x')).toEqual({ names: [], failed: '', cut: false })
  })

  // a word most of the names hold must not cut the one name another word of the question means
  const numbered = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`)
  it.each([
    ['spans in the alpha namespace', 'span.f', 'resource.k8s.namespace.name'],
    ['logs of the alpha namespace', 'log.f', 'kubernetes.namespace_name'],
    ['http request errors in the alpha namespace', 'http.request.error.f', 'kubernetes.namespace_name'],
    ['{kubernetes.namespace_name="alpha" parse error at line 1, col 22', 'line.error.f', 'kubernetes.namespace_name'],
  ])('puts the namespace name first for "%s"', async (question, prefix, wanted) => {
    const many = [...numbered(prefix, 130), wanted]
    expect((await attributeNamesFor({ suggest: vi.fn(), attributeNames: async () => many }, question)).names[0]).toBe(wanted)
  })

  // a question that does not say "namespace" still needs that label
  it.each([
    ['alpha에서 난 에러', 'a'],
    ['errors in alpha', 'a'],
    ['error logs of the checkout pod in alpha', 'kubernetes.pod_labels.'],
  ])('keeps the common filter names of a cut list for "%s"', async (question, prefix) => {
    const common = ['k8s_namespace_name', 'level', 'kubernetes.pod_name', 'resource.service.name', 'detected_level', 'severity_text', 'container']
    const many = [...numbered(prefix, 130), ...common]
    const { names } = await attributeNamesFor({ suggest: vi.fn(), attributeNames: async () => many }, question)
    expect(names).toHaveLength(100)
    expect(names).toEqual(expect.arrayContaining(common))
  })

  // the question of the report, on a store that holds more names than a press sends
  it.each(['alpha 네임스페이스의 파드', 'alpha 네임스페이스의 로그'])('keeps the namespace label for "%s"', async (question) => {
    const many = [...Array.from({ length: 150 }, (_, i) => `a${i}`), 'k8s_namespace_name']
    expect((await attributeNamesFor({ suggest: vi.fn(), attributeNames: async () => many }, question)).names).toContain('k8s_namespace_name')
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

  it('keeps that an answer it could not read ended at its length', async () => {
    const r = await exploreAsk(vi.fn(async () => answer({ invalid: true, cut: true })), input)
    expect(r).toMatchObject({ unreadable: true, cut: true, expr: null })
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
