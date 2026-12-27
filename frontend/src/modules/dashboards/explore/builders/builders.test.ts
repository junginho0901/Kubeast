import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

import { COUNT_WINDOWS, buildLogQuery, matcherProblem, parseLogQuery, quote, EMPTY_STATE, type LogBuilderState } from './logBuilder'
import { EMPTY_TEMPO, buildTempoQuery, durationNs, tempoProblem } from './tempoBuilder'
import { builderFor } from './builderFor'

vi.mock('../../api', () => ({
  queryApi: {},
  traceApi: { tags: vi.fn(async (_c: string, o: { scope?: string; tag?: string }) => (o.tag ? { values: ['cart', 'pay'] } : { scopes: { [o.scope as string]: ['http.route'] } })) },
}))
vi.mock('../../queries', () => ({ dashboardQueries: { run: <T,>(f: () => Promise<T>) => f() }, labelRange: () => ({ since: '3600s' }) }))

const st = (over: Partial<LogBuilderState>): LogBuilderState => ({ ...EMPTY_STATE, ...over })

describe('the log builder', () => {
  it('writes LogQL and LogsQL from matchers, a phrase and a count', () => {
    const s = st({ matchers: [{ label: 'namespace', op: '=', value: 'web' }, { label: 'app', op: '!=', value: 'x' }], contains: 'err "a"' })
    expect(buildLogQuery('loki', s)).toBe('{namespace="web", app!="x"} |= "err \\"a\\""')
    expect(buildLogQuery('loki', { ...s, mode: 'count', window: '1h' })).toBe('count_over_time({namespace="web", app!="x"} |= "err \\"a\\"" [1h])')
    const v = st({ matchers: [{ label: 'k8s.namespace.name', op: '=', value: 'web' }], contains: 'error', mode: 'count' })
    expect(buildLogQuery('victorialogs', v)).toBe('{k8s.namespace.name="web"} "error" | stats count()')
    expect(buildLogQuery('victorialogs', { ...v, mode: 'lines', contains: '' })).toBe('{k8s.namespace.name="web"}')
  })

  it('refuses the combinations that make no query', () => {
    const m = (label: string, op: '=' | '!=' | '=~' | '!~', value: string) => ({ label, op, value })
    expect(matcherProblem('loki', [])).toBe('noMatcher')
    expect(matcherProblem('loki', [m('a b', '=', 'x')])).toBe('badLabel')
    expect(matcherProblem('loki', [m('a', '!=', 'x')])).toBe('needsPositive')
    expect(matcherProblem('loki', [m('a', '=~', '.*')])).toBe('needsPositive')
    expect(matcherProblem('loki', [m('a', '=~', '(')])).toBe('badRegex')
    expect(matcherProblem('loki', [m('a', '=', 'x'), m('a', '=', 'y')])).toBe('conflict')
    expect(matcherProblem('loki', [m('a', '=~', 'w.+')])).toBeNull()
    expect(matcherProblem('victorialogs', [m('a.b', '!=', 'x')])).toBeNull()
    expect(matcherProblem('loki', [m('a.b', '=', 'x')])).toBe('badLabel')
    expect(buildLogQuery('loki', st({ matchers: [m('a', '!=', 'x')] }))).toBe('')
  })

  it('takes its own queries back and leaves other text alone', () => {
    for (const store of ['loki', 'victorialogs'] as const) {
      const s = st({ matchers: [{ label: 'a', op: '=~', value: 'w\\.x' }, { label: 'b', op: '=', value: 'q"z' }], contains: 'oops', mode: 'count', window: '15m' })
      expect(parseLogQuery(store, buildLogQuery(store, s))).toEqual(store === 'loki' ? s : { ...s, window: '5m' })
    }
    expect(parseLogQuery('loki', '{a="b"} | json')).toBeNull()
    expect(parseLogQuery('loki', 'rate({a="b"}[5m])')).toBeNull()
    expect(parseLogQuery('victorialogs', 'error')).toBeNull()
    expect(COUNT_WINDOWS).toContain('5m')
    expect(quote('a\\b')).toBe('"a\\\\b"')
  })
})

describe('the TraceQL builder', () => {
  it('writes one spanset filter', () => {
    const s = { ...EMPTY_TEMPO, service: 'cart', spanName: 'GET /x', minDuration: '500ms', status: 'error' as const, tags: [{ scope: 'span' as const, name: 'http.route', op: '=~' as const, value: '/a.*' }] }
    expect(buildTempoQuery(s)).toBe('{ resource.service.name = "cart" && name = "GET /x" && duration >= 500ms && status = error && span.http.route =~ "/a.*" }')
  })

  it('refuses an empty filter, a bad duration, a reversed range, a bad attribute and a bad regular expression', () => {
    expect(tempoProblem(EMPTY_TEMPO)).toBe('empty')
    expect(buildTempoQuery(EMPTY_TEMPO)).toBe('')
    expect(tempoProblem({ ...EMPTY_TEMPO, minDuration: '5' })).toBe('badDuration')
    expect(tempoProblem({ ...EMPTY_TEMPO, minDuration: '2s', maxDuration: '500ms' })).toBe('durationOrder')
    expect(tempoProblem({ ...EMPTY_TEMPO, tags: [{ scope: 'span', name: 'a b', op: '=', value: '' }] })).toBe('badTag')
    expect(tempoProblem({ ...EMPTY_TEMPO, tags: [{ scope: 'span', name: 'a', op: '=~', value: '(' }] })).toBe('badRegex')
    expect(durationNs('1.5s')).toBe(1.5e9)
  })
})

describe('where the tools show', () => {
  it('has a builder for the log and trace stores only', () => {
    expect(builderFor('loki')).toBe('log')
    expect(builderFor('victorialogs')).toBe('log')
    expect(builderFor('tempo')).toBe('tempo')
    expect(builderFor('prometheus')).toBeNull()
  })

  it('reads trace names through the one-minute cache, one read each, and none for other stores', async () => {
    const { completionSource } = await import('../source')
    const keys: unknown[][] = []
    const read = <T,>(key: unknown[], f: () => Promise<T>) => { keys.push(key); return f() }
    const tempo = completionSource({ store: 'tempo', cluster: 'c', fromMs: 0, toMs: 3_600_000, read })
    expect(tempo.scope).toEqual({ cluster: 'c', source: '' })
    expect(await tempo.traceNames?.tagNames('span')).toEqual({ names: ['http.route'] })
    expect(await tempo.traceNames?.tagValues('resource.service.name')).toEqual({ names: ['cart', 'pay'] })
    expect(await tempo.traceNames?.tagValues('bad name')).toEqual({ names: [] })
    expect(keys.map((k) => k[2])).toEqual(['traceTagNames', 'traceTagValues'])
    expect(completionSource({ store: 'loki', cluster: 'c', fromMs: 0, toMs: 1, read }).traceNames).toBeUndefined()
  })

  it('keeps the history out of the AI: no file of the history or the builders names an AI module', () => {
    for (const f of ['history.ts', 'builders/logBuilder.ts', 'builders/tempoBuilder.ts', 'builders/QueryTools.tsx']) {
      const text = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
      expect(text, f).not.toMatch(/from '[^']*(exploreAi|ExploreAssist|\/ai\/|chat)/)
    }
  })
})
