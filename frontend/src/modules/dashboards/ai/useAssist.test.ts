import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const post = vi.hoisted(() => vi.fn())
const other = vi.hoisted(() => vi.fn())
const aiState = vi.hoisted(() => ({ value: 'on' }))
const matrix = vi.hoisted(() => ({ value: {} as Record<string, string[]> }))
// what "Why is it empty?" kept in the query client
const whys = vi.hoisted(() => ({ value: [] as [unknown[], unknown][] }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: { permissions_matrix: matrix.value } }),
  // a fix press reads the scrape targets through the query client's cache: here no cache, the read as it is
  useQueryClient: () => ({ getQueryData: () => undefined, getQueriesData: () => whys.value, fetchQuery: (o: { queryFn: () => Promise<unknown> }) => o.queryFn() }),
}))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useAIState: () => aiState.value }))
vi.mock('@/services/api', () => ({ api: { me: () => undefined } }))
vi.mock('@/services/api/client', () => ({ client: { post, put: other, patch: other, delete: other, get: other } }))
vi.mock('@/utils/uiLang', () => ({ uiLang: () => 'en' }))

import { panelForm } from '../edit/draft'
import type { AssistAnswer, EditorDraft } from './assist'
import { ANSWER_FAILURES, CUT_ANSWER, TOOL_PERMISSION, UNREADABLE_ANSWER, readTargets, useAssist, type AssistInput } from './useAssist'

// The AI help's hook: one request per press and none by itself, the answer's actions fill the draft and one undo takes
// them back, a third applied query proposal is the last, and nothing it does writes a dashboard (S3: LLM calls = presses,
// no save without the person). What the person types while an answer is awaited stays, and the undo puts back the AI's
// own fields alone.

const ALL = [TOOL_PERMISSION, 'resource.dashboard.read', 'resource.dashboard.write']
const first: EditorDraft = {
  form: panelForm({ kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'rate(cpu_seconds_total[5m' }] }),
  place: { section: 0, x: '0', y: '0', w: '6', h: '4' },
  time: { from: 'now-1h', to: 'now' },
}
// the draft the editor holds now: setDraft moves it, as the editor's own state does, and the person's typing moves it too
let current: EditorDraft = first
const typed = (change: Partial<EditorDraft['form']>) => { current = { ...current, form: { ...current.form, ...change } } }
const answer = (over: Partial<AssistAnswer> = {}): { data: AssistAnswer } => ({ data: { say: 'Closed the bracket.', actions: [{ id: 'set_query', args: { ref_id: 'A', expr: 'rate(cpu[5m])' } }], ask: [], dropped: [], tries: 1, ...over } })
const setDraft = vi.fn()
const source = {
  metrics: vi.fn(async () => ({ items: [{ name: 'up' }], truncated: false })),
  labelNames: vi.fn(async () => ({ items: ['namespace', 'pod'], truncated: false })),
  labelValues: vi.fn(), reads: () => 0,
}
const resolveQueries = vi.fn((qs: EditorDraft['form']['queries']) => qs.map((q) => ({ ...q, expr: (q.expr ?? '').replace('$ns', 'prod') })))
const input = (over: Partial<AssistInput> = {}): AssistInput => ({
  cluster: 'c1', scopeCluster: 'c1', dashboardId: 'd1', draft: current, setDraft, suggested: [], error: 'parse error', empty: false,
  source: source as never, window: { start: 1, end: 100, step: 10 }, panel: { title: 'CPU', unit: '' }, resolveQueries, ...over,
})
const hook = (over: Partial<AssistInput> = {}) => fakeRender(() => useAssist(input(over)))
const tick = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  fakeUnmount()
  post.mockReset()
  other.mockReset()
  source.metrics.mockClear()
  source.labelNames.mockClear()
  resolveQueries.mockClear()
  current = first
  whys.value = []
  setDraft.mockReset()
  setDraft.mockImplementation((d: EditorDraft) => { current = d })
  aiState.value = 'on'
  matrix.value = { c1: ALL }
})

describe('the AI help hook', () => {
  // what the queries returned is told only where it is what the panel draws
  const math = { refId: 'C', hide: false, ext: { datasource: { type: '__expr__', uid: '__expr__' }, type: 'math', expression: '$A / $B * 100' } }
  it.each([
    ['hidden queries and an expression', [{ refId: 'A', expr: 'a', hide: true }, { refId: 'B', expr: 'b', hide: true }, math], []],
    ['a calculated field', [{ refId: 'A', expr: 'a' }], [{ id: 'calculateField', options: {} }]],
    ['a reduce', [{ refId: 'A', expr: 'a' }], [{ id: 'reduce', options: { reducers: ['sum'] } }]],
    ['one hidden query', [{ refId: 'A', expr: 'a' }, { refId: 'B', expr: 'b', hide: true }], []],
  ])('tells no range of the values with %s', async (_, queries, transforms) => {
    post.mockResolvedValue(answer())
    current = { ...first, form: { ...first.form, queries: queries as never, transforms: transforms as never } }
    await hook({ drawn: { series: 1 }, drawnValues: { min: 10, max: 120000 } }).run('adjust', 'thresholds')
    expect((post.mock.calls[0][1] as { facts: { drawn: unknown } }).facts.drawn).toEqual({ series: 1 })
  })

  it('tells it of plain queries, and with a transformation that is off', async () => {
    post.mockResolvedValue(answer())
    current = { ...first, form: { ...first.form, transforms: [{ id: 'reduce', options: {}, disabled: true }] as never } }
    await hook({ drawn: { series: 1 }, drawnValues: { min: 1, max: 3 } }).run('adjust', 'thresholds')
    expect((post.mock.calls[0][1] as { facts: { drawn: unknown } }).facts.drawn).toEqual({ series: 1, min: 1, max: 3 })
  })

  it('explains with the unit each query is drawn in, not the panel\'s default for all', async () => {
    post.mockResolvedValue(answer({ say: 'x' }))
    const written = {
      kind: 'timeseries', queries: [], fieldDefaults: { unit: 'percent' },
      overrides: [{ matcher: { kind: 'byRefId', value: 'B' }, set: { unit: 'bytes' } }],
    }
    current = { ...first, form: { ...first.form, unit: 'percent', queries: [{ refId: 'A', expr: 'cpu' }, { refId: 'B', expr: 'mem' }] } }
    await hook({ written }).run('explain_panel')
    expect((post.mock.calls[0][1] as { panel: unknown }).panel).toMatchObject({ title: '(units: A percent, B bytes) CPU', unit: '' })
  })

  it('tells a log store\'s query its own label names and no metric name, from one read, and its lines’ levels from another', async () => {
    post.mockResolvedValue(answer())
    other.mockResolvedValue({ data: { values: ['k8s_namespace_name', 'app'] } })
    current = { ...first, form: { ...first.form, queries: [{ refId: 'A', store: 'loki', expr: '' }] } }
    await hook().run('write_query', 'pods of the alpha namespace')
    expect(post.mock.calls[0][1]).toMatchObject({ metrics: [], labels: ['k8s_namespace_name', 'app'] })
    expect(source.metrics).not.toHaveBeenCalled()
    expect(source.labelNames).not.toHaveBeenCalled()
    expect(other).toHaveBeenCalledTimes(2)
    expect(other.mock.calls.every((c) => String(c[0]).includes('/logsearch/labels'))).toBe(true)
  })

  it('tells the levels of the panel\'s log query when its first query is a metric one, and holds a level filter to it', async () => {
    const levels = (lines: number) => ({ lines, with_level: lines, name: 'level', kind: 'label', values: [], metadata_names: ['trace_id'], filters: { error: '| level="error"' }, text_filters: { error: '|= "error"' }, unclassified: [], failed: '' })
    other.mockImplementation(async (_p: string, c?: { params?: { levels?: string; q?: string } }) => ({ data: { values: ['app'], ...(c?.params?.levels ? { levels: levels(c.params.levels === 'only' ? 0 : 9) } : {}) } }))
    post.mockResolvedValue(answer({ actions: [{ id: 'set_query', args: { ref_id: 'B', expr: '{app="a"} | level="error"' } }] }))
    current = { ...first, form: { ...first.form, queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }, { refId: 'B', store: 'loki', expr: '{app="a"}' }] } }
    await hook().run('write_query', 'errors of a')
    const facts = (post.mock.calls[0][1] as { facts: { levels?: { name: string }; lists?: { of: string; ref?: string }[] } }).facts
    expect(facts.levels?.name).toBe('level')
    expect(facts.lists).toContainEqual(expect.objectContaining({ of: 'metadata', ref: 'B' }))
    // no line of the written filter's selector was read, so the answer's filter was checked
    expect(other.mock.calls.some((c) => c[1]?.params?.levels === 'only')).toBe(true)
  })

  it('tells the levels of the log query the answer card asks the fix of, not of the first log query', async () => {
    post.mockResolvedValue(answer())
    other.mockResolvedValue({ data: { values: ['app'] } })
    current = { ...first, form: { ...first.form, queries: [{ refId: 'A', store: 'loki', source: 'one', expr: '{app="a"}' }, { refId: 'B', store: 'victorialogs', source: 'two', expr: 'app:="b"' }] } }
    await hook().run('fix_query', '', {}, { ref: 'B' })
    const read = other.mock.calls.filter((c) => (c[1]?.params as { levels?: string } | undefined)?.levels)
    expect(read.map((c) => (c[1]!.params as { source?: string }).source)).toEqual(['two'])
  })

  const levelsOf = (over: object = {}) => ({ lines: 9, with_level: 9, name: 'level', kind: 'label', values: [], metadata_names: [], filters: { error: '| level="error"' }, text_filters: { error: '|= "error"' }, unclassified: [], failed: '', ...over })
  const answersLevels = (over: object = {}) => other.mockImplementation(async (_p: string, c?: { params?: { levels?: string } }) => ({ data: { values: ['app'], ...(c?.params?.levels ? { levels: levelsOf(over) } : {}) } }))
  const levelSources = () => other.mock.calls.filter((c) => (c[1]?.params as { levels?: string } | undefined)?.levels === 'true').map((c) => (c[1]!.params as { source?: string }).source)
  const logs = (refId: string, source: string, hide?: boolean) => ({ refId, store: 'loki', source, expr: '', ...(hide ? { hide } : {}) })
  const panel = (queries: EditorDraft['form']['queries']) => { current = { ...first, form: { ...first.form, queries } } }
  const up = { refId: 'A', store: 'prometheus', expr: 'up' }

  it.each([
    ['the first log query that is not hidden', [up, logs('B', 'one', true), logs('C', 'two')], 'two'],
    ['the first of them when all are hidden', [up, logs('B', 'one', true), logs('C', 'two', true)], 'one'],
  ])('reads the levels of %s, and says whose they are', async (_, queries, source) => {
    post.mockResolvedValue(answer())
    answersLevels()
    panel(queries)
    await hook().run('write_query', 'errors')
    expect(levelSources()).toEqual([source])
    expect((post.mock.calls[0][1] as { facts: { levels: { ref: string } } }).facts.levels.ref).toBe(source === 'two' ? 'C' : 'B')
  })

  it('does not say whose the levels are of a panel with one query, reads none for an explanation, and none for a fix of a metric query\'s card', async () => {
    post.mockResolvedValue(answer())
    answersLevels()
    panel([logs('A', 'one')])
    await hook().run('write_query', 'errors')
    expect((post.mock.calls[0][1] as { facts: { levels: object } }).facts.levels).not.toHaveProperty('ref')
    other.mockClear()
    await hook().run('explain_panel')
    panel([up, logs('B', 'two')])
    await hook().run('fix_query', '', {}, { ref: 'A' })
    expect(levelSources()).toEqual([])
  })

  it('keeps the card\'s query when the model\'s question is answered', async () => {
    post.mockResolvedValue(answer({ actions: [], ask: [{ field: 'x', question: 'which', choices: ['a'] }] } as never))
    answersLevels()
    panel([logs('A', 'one'), logs('B', 'two')])
    await hook().run('fix_query', '', {}, { ref: 'B' })
    other.mockClear()
    await hook().answer()
    expect(levelSources()).toEqual(['two'])
  })

  it('labels and metric names pass over a hidden query', async () => {
    post.mockResolvedValue(answer())
    const stores: Record<string, typeof source> = { pa: { ...source, labelNames: vi.fn(async () => ({ items: ['of_a'], truncated: false })) }, pb: { ...source, labelNames: vi.fn(async () => ({ items: ['of_b'], truncated: false })) } }
    const sourceFor = vi.fn((name: string) => ({ source: stores[name] as never }))
    panel([{ refId: 'A', store: 'prometheus', source: 'pa', expr: 'a_total', hide: true }, { refId: 'B', store: 'prometheus', source: 'pb', expr: 'b_total' }])
    await hook({ sourceFor }).run('fix_query')
    expect(post.mock.calls[0][1]).toMatchObject({ labels: ['of_b'] })
    sourceFor.mockClear()
    await hook({ sourceFor }).loadNames!('metric', 'b')
    expect(sourceFor.mock.calls).toEqual([['pb']])
  })

  const promStores = () => {
    const of = (label: string) => ({ ...source, labelNames: vi.fn(async (_metric?: unknown) => ({ items: [label], truncated: false })) })
    const stores: Record<string, ReturnType<typeof of>> = { pa: of('of_a'), pb: of('of_b') }
    return { stores, sourceFor: vi.fn((name: string) => ({ source: stores[name] as never })) }
  }
  const metricQuery = (refId: string, store: string, expr: string) => ({ refId, store: 'prometheus', source: store, expr })
  const sent = () => post.mock.calls[0][1] as { labels: string[]; facts: { lists: { of: string; ref?: string; names?: string[] }[] } }

  it('reads the labels of the first metric query shown, under its own ref, when a log query stands first', async () => {
    post.mockResolvedValue(answer())
    answersLevels()
    const { stores, sourceFor } = promStores()
    panel([logs('A', 'one'), { ...metricQuery('B', 'pa', 'a_total'), hide: true }, metricQuery('C', 'pb', 'b_total')])
    await hook({ sourceFor }).run('write_query', 'requests')
    expect(stores.pb.labelNames.mock.calls).toEqual([['b_total']])
    expect(stores.pa.labelNames).not.toHaveBeenCalled()
    expect(sent().labels).toEqual(['app'])
    expect(sent().facts.lists).toContainEqual(expect.objectContaining({ of: 'labels', ref: 'C', state: 'ok', names: ['of_b'] }))
  })

  it('reads the labels of the metric query the answer card asks the fix of, from its store', async () => {
    post.mockResolvedValue(answer())
    const { stores, sourceFor } = promStores()
    panel([metricQuery('A', 'pa', 'a_total'), metricQuery('B', 'pb', 'b_total')])
    await hook({ sourceFor }).run('fix_query', '', {}, { ref: 'B' })
    expect(stores.pb.labelNames.mock.calls).toEqual([['b_total']])
    expect(stores.pa.labelNames).not.toHaveBeenCalled()
    expect(sent().labels).toEqual([])
    expect(sent().facts.lists).toContainEqual({ of: 'labels', ref: 'B', state: 'ok', cut: false, names: ['of_b'] })
  })

  it('checks a filter in the language and with the variables of its log query, and takes the notice\'s button away once that query is edited', async () => {
    answersLevels()
    post.mockResolvedValue(answer({ actions: [{ id: 'set_query', args: { ref_id: 'B', expr: '{app="$ns"} |= "error"' } }] }))
    panel([up, logs('B', 'two')])
    await hook().run('write_query', 'errors')
    const button = () => hook().told?.find((n) => n.id === 'words_search')?.action
    expect(button()).toBeDefined()
    typed({ queries: [up, { ...logs('B', 'two'), expr: '{app="mine"}' }] })
    expect(button()).toBeUndefined()
    expect(hook().told?.map((n) => n.id)).toContain('words_search')

    resolveQueries.mockClear()
    post.mockResolvedValue(answer({ actions: [{ id: 'set_query', args: { ref_id: 'B', expr: '{app="$ns"} | level="error"' } }] }))
    panel([up, logs('B', 'two')])
    await hook().run('write_query', 'errors')
    expect(resolveQueries.mock.calls.map((c) => c[0])).toContainEqual([expect.objectContaining({ refId: 'B', store: 'loki', expr: '{app="$ns"} | level="error"' })])
  })

  it('says whose the label names are only when the first query is hidden', async () => {
    post.mockResolvedValue(answer())
    other.mockResolvedValue({ data: { values: ['app'] } })
    const of = () => (post.mock.calls.at(-1)![1] as { facts: { labels_of?: string } }).facts.labels_of
    panel([logs('A', 'one', true), logs('B', 'two')])
    await hook().run('write_query', 'errors')
    expect(of()).toBe('B')
    panel([logs('A', 'one'), logs('B', 'two', true)])
    await hook().run('write_query', 'errors')
    expect(of()).toBeUndefined()
  })

  it('still tells a card\'s second fix what the panel\'s fix wrote into its query and was not kept', async () => {
    answersLevels()
    panel([up, logs('B', 'two')])
    const write = async (expr: string, ref?: string) => {
      post.mockResolvedValueOnce(answer({ actions: [{ id: 'set_query', args: { ref_id: 'B', expr } }] }))
      await hook().run('fix_query', '', {}, ref ? { ref } : undefined)
      return (post.mock.calls.at(-1)![1] as { facts: { tried?: string[] } }).facts.tried
    }
    await write('{app="b1"}')
    await write('{app="b2"}', 'B')
    expect(await write('{app="b3"}', 'B')).toEqual(['{app="b1"}'])
  })

  const pressB = async (ref: string, expr?: string, press = ref) => {
    post.mockResolvedValueOnce(answer({ actions: expr ? [{ id: 'set_query', args: { ref_id: ref, expr } }] : [] }))
    await hook().run('fix_query', '', {}, { ref: press })
    return (post.mock.calls.at(-1)![1] as { facts: { tried?: string[] } }).facts.tried
  }

  it('tells nothing of what was written into one empty log query to another empty one of the same store', async () => {
    answersLevels()
    panel([up, logs('B', 'two'), logs('C', 'two')])
    await pressB('B', '{app="b1"}')
    expect(await pressB('C')).toBeUndefined()
  })

  it('still tells a fix what was written and not kept after the person changed a character of it', async () => {
    answersLevels()
    panel([up, logs('B', 'two')])
    await pressB('B', '{app="b1"}')
    typed({ queries: [up, { ...logs('B', 'two'), expr: '{app="b2"}' }] })
    expect(await pressB('B')).toEqual(['{app="b1"}'])
  })

  it('keeps a list with its query\'s name as queries are added and taken away', async () => {
    answersLevels()
    panel([up, logs('B', 'two')])
    await pressB('B', '{app="b1"}')
    const written = current.form.queries[1]
    panel([up, written, logs('C', 'two')])
    expect(await pressB('C')).toBeUndefined()
    panel([up, logs('C', 'two')])
    hook()
    // a query added after takes the free name and nothing that was said of the one before
    panel([up, logs('C', 'two'), logs('B', 'two')])
    expect(await pressB('B')).toBeUndefined()
  })

  it('keeps nothing of a query taken away while its answer was awaited', async () => {
    answersLevels()
    panel([up, logs('B', 'two')])
    post.mockImplementationOnce(async () => { panel([up]); hook(); return answer({ actions: [{ id: 'set_query', args: { ref_id: 'A', expr: 'up{job="b1"}' } }] }) })
    await hook().run('fix_query', '', {}, { ref: 'B' })
    hook()
    panel([up, logs('B', 'two')])
    expect(await pressB('B')).toBeUndefined()
  })

  it('tells a second press about a query what its first wrote into another', async () => {
    answersLevels()
    panel([up, logs('B', 'two')])
    await pressB('B', '{app="b1"}', 'A')
    expect(await pressB('B', undefined, 'A')).toEqual(['{app="b1"}'])
  })

  it('drops an answer whose levels could not be read once another cluster is shown', async () => {
    matrix.value = { c1: ALL, c2: ALL }
    other.mockImplementation(async (_p: string, c?: { params?: { levels?: string } }) => {
      if (c?.params?.levels) { hook({ cluster: 'c2' }); throw new Error('gone') }
      return { data: { values: ['app'] } }
    })
    post.mockResolvedValue(answer({ actions: [{ id: 'set_query', args: { ref_id: 'B', expr: '{app="a"} |= "error"' } }] }))
    panel([up, logs('B', 'two')])
    await hook().run('fix_query', '', {}, { ref: 'A' })
    expect(setDraft).not.toHaveBeenCalled()
  })

  const levelButton = () => hook().told?.find((n) => n.id === 'words_search')?.action
  const wordsFor = (ref: string) => answer({ actions: [{ id: 'set_query', args: { ref_id: ref, expr: '{app="a"} |= "error"' } }] })

  it('holds a level filter to the lines when the fix of a metric query\'s card writes the log query beside it', async () => {
    answersLevels()
    post.mockResolvedValue(wordsFor('B'))
    panel([up, logs('B', 'two')])
    await hook().run('fix_query', '', {}, { ref: 'A' })
    expect(levelSources()).toEqual(['two'])
    expect(levelButton()).toBeDefined()
  })

  it('says no rows of a query that ran, not of a hidden one before it', async () => {
    post.mockResolvedValue(answer())
    panel([{ ...up, hide: true }, { ...up, refId: 'B' }])
    await hook({ empty: true }).run('fix_query')
    expect((post.mock.calls[0][1] as { facts: { result: { ref: string } } }).facts.result.ref).toBe('B')
  })

  it('reads the label names of the log query that is not hidden', async () => {
    post.mockResolvedValue(answer())
    other.mockResolvedValue({ data: { values: ['app'] } })
    panel([logs('A', 'one', true), logs('B', 'two')])
    await hook().run('fix_query')
    const labels = other.mock.calls.filter((c) => !(c[1]?.params as { levels?: string }).levels).map((c) => (c[1]!.params as { source?: string }).source)
    expect(labels[0]).toBe('two')
  })

  it.each([['store', { store: 'victorialogs' }], ['source', { source: 'three' }]])('takes a notice\'s button away once its query\'s %s is another', async (_, change) => {
    answersLevels()
    post.mockResolvedValue(wordsFor('B'))
    panel([up, logs('B', 'two')])
    await hook().run('write_query', 'errors')
    const written = current.form.queries[1]
    expect(levelButton()).toBeDefined()
    typed({ queries: [up, { ...written, ...change }] })
    expect(levelButton()).toBeUndefined()
  })

  it('gives no button over a query edited while the answer was awaited, not even once that query is gone', async () => {
    answersLevels()
    panel([up, logs('B', 'two')])
    post.mockImplementation(async () => { typed({ queries: [up, { ...logs('B', 'two'), expr: '{app="mine"}' }] }); hook(); return wordsFor('B') })
    await hook().run('write_query', 'errors')
    expect(hook().told?.map((n) => n.id)).toContain('words_search')
    expect(levelButton()).toBeUndefined()
    typed({ queries: [up] })
    expect(levelButton()).toBeUndefined()
  })

  it('tells one log query\'s card nothing of what was written into another of the same store', async () => {
    answersLevels()
    panel([up, logs('B', 'two'), { ...logs('C', 'two'), expr: '{app="c"}' }])
    for (const expr of ['{app="b1"}', '{app="b2"}']) {
      post.mockResolvedValueOnce(answer({ actions: [{ id: 'set_query', args: { ref_id: 'B', expr } }] }))
      await hook().run('fix_query', '', {}, { ref: 'B' })
    }
    post.mockResolvedValueOnce(answer())
    await hook().run('fix_query', '', {}, { ref: 'C' })
    expect((post.mock.calls.at(-1)![1] as { facts: { tried?: string[] } }).facts.tried).toBeUndefined()
  })

  it('looks a metric name up in the metric query\'s store when a log query stands first', async () => {
    const named = { ...source, metrics: vi.fn(async () => ({ items: [{ name: 'other_up' }], truncated: false })) }
    const sourceFor = vi.fn(() => ({ source: named as never }))
    current = { ...first, form: { ...first.form, queries: [{ refId: 'A', store: 'loki', expr: '' }, { refId: 'B', store: 'prometheus', source: 'second', expr: '' }] } }
    expect(await hook({ sourceFor }).loadNames!('metric', 'oth')).toMatchObject({ items: ['other_up'] })
    expect(sourceFor).toHaveBeenCalledWith('second')
  })

  it('keeps a query of another language out of a log panel, and says the label names could not be read', async () => {
    post.mockResolvedValue(answer({ actions: [{ id: 'set_query', args: { ref_id: 'A', expr: 'sum(up)' } }] }))
    other.mockRejectedValue(new Error('refused'))
    current = { ...first, form: { ...first.form, queries: [{ refId: 'A', store: 'loki', expr: '{app="a"}' }] } }
    await hook().run('fix_query')
    expect(post.mock.calls[0][1]).toMatchObject({ metrics: [], labels: [] })
    expect(post.mock.calls[0][1]).toMatchObject({ facts: { lists: [expect.objectContaining({ of: 'labels', state: 'failed' })] } })
    expect(current.form.queries[0].expr).toBe('{app="a"}')
    expect(hook().notices.map((n) => n.key)).toEqual(['namesUnread', 'otherLanguage'])
  })

  it('reads the metric names of the store a Prometheus query names', async () => {
    post.mockResolvedValue(answer())
    const named = { ...source, metrics: vi.fn(async () => ({ items: [{ name: 'other_up' }], truncated: false })) }
    const sourceFor = vi.fn(() => ({ source: named as never }))
    current = { ...first, form: { ...first.form, queries: [{ refId: 'A', store: 'prometheus', source: 'second', expr: '' }] } }
    await hook({ sourceFor }).run('write_query', 'is it up')
    expect(sourceFor).toHaveBeenCalledWith('second')
    expect(post.mock.calls[0][1]).toMatchObject({ metrics: ['other_up'] })
    expect(source.metrics).not.toHaveBeenCalled()
  })

  it('does not ask the person to check a query it refused for its syntax', async () => {
    post.mockResolvedValue(answer({ actions: [{ id: 'set_query', args: { ref_id: 'A', expr: '{app="a"} | unknownstage(x)' } }] }))
    other.mockResolvedValue({ data: { values: ['app'] } })
    current = { ...first, form: { ...first.form, queries: [{ refId: 'A', store: 'loki', expr: '' }] } }
    await hook().run('write_query', 'errors')
    expect(current.form.queries[0].expr).toBe('')
    expect(hook().syntaxRefused).not.toBeNull()
    expect(hook().notices).toEqual([])
  })

  it('asks nothing by itself: renders and re-renders make no request', async () => {
    hook()
    hook()
    hook()
    await tick()
    expect(post).not.toHaveBeenCalled()
  })

  it('asks nothing by itself whatever changes under it: a draft, an error, an empty preview, the grants, a window', async () => {
    post.mockResolvedValue(answer())
    hook()
    typed({ title: 'x' })
    hook({ error: 'refused', empty: true })
    hook({ suggested: ['stat'], window: { start: 5, end: 500, step: 10 } })
    matrix.value = { c1: [TOOL_PERMISSION, 'resource.dashboard.read'] }
    hook()
    matrix.value = { c1: ALL }
    hook()
    await tick()
    await tick()
    expect(post).not.toHaveBeenCalled()
    expect(source.metrics).not.toHaveBeenCalled()
  })

  it('is one request for each press, to the one route, with the screen cluster in the header and none in the body', async () => {
    post.mockResolvedValue(answer())
    await hook().run('fix_query')
    await hook().run('adjust', 'show it in MiB')
    await hook().run('explain_panel')
    expect(post).toHaveBeenCalledTimes(3)
    for (const [path, body, config] of post.mock.calls) {
      expect(path).toBe('/ai/screen-assist')
      expect(config.headers).toEqual({ 'X-Cluster-Name': 'c1' })
      expect(JSON.stringify(body)).not.toMatch(/"cluster"/)
    }
  })

  it('is one request for a press that arrives twice at once (a double click before the screen shows the work)', async () => {
    post.mockResolvedValue(answer())
    const a = hook()
    await Promise.all([a.run('adjust', 'bytes'), a.run('adjust', 'bytes'), a.run('explain_panel')])
    expect(post).toHaveBeenCalledTimes(1)
    // and the next press, when the first has ended, goes
    await hook().run('adjust', 'again')
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('sends the names of the metric and its labels, never a value', async () => {
    post.mockResolvedValue(answer())
    await hook().run('fix_query')
    const body = post.mock.calls[0][1]
    expect(body.metrics).toEqual(['up'])
    expect(body.labels).toEqual(['namespace', 'pod'])
    expect(source.labelNames).toHaveBeenCalledWith('cpu_seconds_total')
  })

  it('sends the label names of the metrics the words name when the box is empty', async () => {
    post.mockResolvedValue(answer())
    typed({ queries: [{ refId: 'A', store: 'prometheus', expr: '' }] })
    source.metrics.mockResolvedValueOnce({ items: [{ name: 'app_restarts_total' }], truncated: false })
    await hook().run('write_query', 'restarts of each pod')
    expect(source.labelNames).toHaveBeenCalledTimes(1)
    expect(source.labelNames).toHaveBeenCalledWith('app_restarts_total')
    expect(post.mock.calls[0][1]).toMatchObject({ labels: ['pod', 'namespace'] })
  })

  it('reads every label name when the model asks for more of a list of some metrics', async () => {
    post.mockResolvedValue(answer({ actions: [], look_for: [{ list: 'labels', word: 'uri' }] } as never))
    typed({ queries: [{ refId: 'A', store: 'prometheus', expr: '' }] })
    source.metrics.mockResolvedValueOnce({ items: [{ name: 'app_restarts_total' }, { name: 'node_load1' }], truncated: false })
    await hook().run('write_query', 'restarts of each pod')
    expect(source.labelNames.mock.calls).toEqual([['app_restarts_total'], ['']])
  })

  it('calls the labels a part where the list of metric names was itself cut', async () => {
    post.mockResolvedValue(answer())
    typed({ queries: [{ refId: 'A', store: 'prometheus', expr: '' }] })
    source.metrics.mockImplementation((async () => ({ items: [{ name: 'app_restarts_total' }], truncated: true })) as never)
    await hook().run('write_query', 'restarts')
    source.metrics.mockImplementation(async () => ({ items: [{ name: 'up' }], truncated: false }))
    expect(post.mock.calls[0][1]).toMatchObject({ facts: { lists: expect.arrayContaining([expect.objectContaining({ of: 'labels', cut: true })]) } })
  })

  describe('metric names past the first 200', () => {
    const RESTART = 'kube_pod_container_status_restarts_total'
    const cut = Array.from({ length: 200 }, (_, i) => ({ name: `apiserver_m${String(i).padStart(3, '0')}` }))
    const reads = (): string[] => source.metrics.mock.calls.map((c) => String((c as unknown[])[0]))
    beforeEach(() => {
      source.metrics.mockImplementation((async (p: string) => (p === 'restart' ? { items: [{ name: RESTART }], truncated: false } : { items: cut, truncated: true })) as never)
    })
    afterEach(() => {
      source.metrics.mockImplementation((async () => ({ items: [{ name: 'up' }], truncated: false })) as never)
    })

    it('write_query sends the name the question asks for first, though the plain list is cut before it', async () => {
      post.mockResolvedValue(answer())
      await hook().run('write_query', '재시작 많은 파드')
      const body = post.mock.calls[0][1]
      expect(body.metrics[0]).toBe(RESTART)
      expect(body.facts.lists[0]).toMatchObject({ cut: true })
      expect(reads().length).toBeLessThanOrEqual(5)
    })

    it('every name is read once when no word of the question found one', async () => {
      source.metrics.mockImplementation((async () => ({ items: [{ name: 'up' }], truncated: false })) as never)
      post.mockResolvedValue(answer())
      await hook().run('write_query', '재시작 많은 파드')
      expect(reads().filter((r) => r === '')).toEqual([''])
      expect(reads().length).toBeLessThanOrEqual(5)
    })

    it('fix_query with no text reads by the word of the query\'s metric', async () => {
      current = { ...first, form: panelForm({ kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'rate(kube_pod_container_status_restarts_total[5m])' }] }) }
      post.mockResolvedValue(answer())
      await hook().run('fix_query')
      expect(reads()).toContain('restart')
      expect(reads().length).toBeLessThanOrEqual(5)
    })
  })

  it('T11: sends an SLO panel\'s objective from the draft\'s options, not the default', async () => {
    current = { ...first, form: panelForm({ kind: 'slo', queries: first.form.queries, options: { objective: 99.5, expected: { '*': ['503'] } } }) }
    post.mockResolvedValue(answer())
    await hook().run('explain_panel')
    expect(post.mock.calls[0][1].panel.slo).toEqual({ objective: 99.5, service: '', expected: { '*': ['503'] } })
  })

  it('fills the draft from the answer, reads the preview once for a changed query, and undoes it in one step', async () => {
    post.mockResolvedValue(answer())
    const a = hook()
    await a.run('fix_query')
    expect(setDraft).toHaveBeenCalledTimes(1)
    const [applied, reads] = setDraft.mock.calls[0]
    expect(applied.form.queries[0].expr).toBe('rate(cpu[5m])')
    expect(reads).toBe(true)
    const b = hook()
    expect(b.held.map((c) => c.key)).toEqual(['query:A'])
    b.undo()
    expect(setDraft).toHaveBeenLastCalledWith(first, true)
    expect(hook().held).toEqual([])
  })

  it('gives the draft as it was before the AI while its fields are held, changes no draft and asks nothing more, and none once undone', async () => {
    expect(hook().original).toBeNull()
    post.mockResolvedValue(answer())
    await hook().run('fix_query')
    expect(post).toHaveBeenCalledTimes(1)
    const calls = setDraft.mock.calls.length
    const b = hook()
    expect(b.original?.form.queries[0].expr).toBe('rate(cpu_seconds_total[5m')
    expect(current.form.queries[0].expr).toBe('rate(cpu[5m])')
    // the person's own edit of another field stays in it; the AI's field alone goes back
    typed({ unit: 'bytes' })
    expect(hook().original?.form.unit).toBe('bytes')
    expect(setDraft.mock.calls.length).toBe(calls)
    expect(post).toHaveBeenCalledTimes(1)
    hook().undo()
    expect(hook().original).toBeNull()
  })

  it('applies a threshold or unit change without reading the preview', async () => {
    post.mockResolvedValue(answer({ actions: [{ id: 'set_unit', args: { unit: 'bytes' } }] }))
    await hook().run('adjust', 'bytes')
    expect(setDraft.mock.calls[0][1]).toBe(false)
  })

  it('makes no change from an explanation, and keeps its words apart from the draft', async () => {
    post.mockResolvedValue(answer({ say: 'Pod x rises.', actions: [] }))
    await hook().run('explain_panel')
    expect(setDraft).not.toHaveBeenCalled()
    expect(hook().explanation).toBe('Pod x rises.')
  })

  it('keeps what the server read for an explanation, and drops it and the explanation on the next press', async () => {
    const summary = { reads: 4, queries: [], notes: [], not_read_over_the_limit: ['E'] }
    post.mockResolvedValue(answer({ say: 'ok', actions: [], summary }))
    await hook().run('explain_panel')
    expect(hook().readSummary).toEqual(summary)
    expect(hook().explanation).toBe('ok')
    post.mockResolvedValue(answer({ say: 'ok', actions: [] }))
    await hook().run('adjust', 'x')
    expect(hook().readSummary).toBeUndefined()
    expect(hook().explanation).toBe('')
  })

  it('a press that fails after an explanation leaves neither the explanation nor what was read for it', async () => {
    post.mockResolvedValue(answer({ say: 'Pod x rises.', actions: [], summary: { reads: 1, queries: [], notes: [] } }))
    await hook().run('explain_panel')
    post.mockRejectedValue(new Error('down'))
    await hook().run('adjust', 'x')
    expect(hook().explanation).toBe('')
    expect(hook().readSummary).toBeUndefined()
    expect(hook().failure).not.toBe('')
  })

  it('reads the queries an explanation asks about as the preview sends them, the variables written in', async () => {
    typed({ queries: [{ refId: 'A', store: 'prometheus', expr: 'up{namespace="$ns"}' }] })
    post.mockResolvedValue(answer({ say: 'ok', actions: [] }))
    await hook().run('explain_panel')
    expect(post.mock.calls[0][1].panel.queries[0].expr).toBe('up{namespace="prod"}')
    // a change of the draft is the person's own text: only the explanation reads it resolved
    await hook().run('adjust', 'x')
    expect(post.mock.calls[1][1].panel.queries[0].expr).toBe('up{namespace="$ns"}')
  })

  it('stops proposing queries after the third one, and a later press is offered no query to write', async () => {
    post.mockResolvedValue(answer({ tries: 3 }))
    await hook().run('fix_query')
    await hook().run('fix_query')
    await hook().run('write_query', 'cpu')
    expect(post).toHaveBeenCalledTimes(1)
    await hook().run('adjust', 'unit')
    expect(post).toHaveBeenCalledTimes(2)
    expect(post.mock.calls[1][1].actions).not.toContain('set_query')
  })

  it('does not write a dashboard: nothing but the one POST is ever called', async () => {
    post.mockResolvedValue(answer())
    await hook().run('fix_query')
    hook().undo()
    expect(other).not.toHaveBeenCalled()
    expect(post.mock.calls.every(([path]) => path === '/ai/screen-assist')).toBe(true)
  })

  it('says why a refused or failed press did nothing, and leaves the draft', async () => {
    post.mockRejectedValue({ response: { status: 403, data: { detail: 'permission required: resource.dashboard.write' } } })
    await hook().run('fix_query')
    expect(hook().failure).toBe('permission required: resource.dashboard.write')
    expect(setDraft).not.toHaveBeenCalled()
  })

  it('says so when the model answered nothing it could read, and leaves the draft', async () => {
    post.mockResolvedValue({ data: { say: '', actions: [], ask: [], dropped: [], invalid: true, tries: 0 } })
    await hook().run('adjust', 'x')
    expect(hook().failure).toBe(UNREADABLE_ANSWER)
    expect(setDraft).not.toHaveBeenCalled()
  })

  it('says the answer was too long when what it could not read ended at its length', async () => {
    post.mockResolvedValue({ data: { say: '', actions: [], ask: [], dropped: [], invalid: true, cut: true, tries: 0 } })
    await hook().run('write_query', 'x')
    expect(hook().failure).toBe(CUT_ANSWER)
    expect(ANSWER_FAILURES[hook().failure]).toBe('dashboards.ai.answerCut')
    expect(setDraft).not.toHaveBeenCalled()
  })

  it('is not offered without the tool grant, the dashboards grant or AI, and changes only with the write grant', () => {
    matrix.value = { c1: ['resource.dashboard.read'] }
    expect(hook().available).toBe(false)
    matrix.value = { c1: [TOOL_PERMISSION, 'resource.dashboard.read'] }
    expect(hook()).toMatchObject({ available: true, changes: false })
    matrix.value = { c1: ALL }
    aiState.value = 'off'
    expect(hook().available).toBe(false)
  })
})

describe('what the person typed while the answer was awaited, and what the undo puts back', () => {
  const awaited = () => {
    let release!: (v: unknown) => void
    post.mockReturnValue(new Promise((r) => { release = r }))
    return release
  }

  it('is not written over by the answer: the draft the answer fills is the one of now', async () => {
    const release = awaited()
    const pending = hook().run('adjust', 'bytes')
    await tick()
    typed({ title: 'My own title' })
    hook()
    release(answer({ actions: [{ id: 'set_unit', args: { unit: 'bytes' } }] }))
    await pending
    expect(current.form.title).toBe('My own title')
    expect(current.form.unit).toBe('bytes')
  })

  it('does not take a field the person changed meanwhile, and counts it as not applied', async () => {
    const release = awaited()
    const pending = hook().run('adjust', 'bytes')
    await tick()
    typed({ unit: 'ms' })
    hook()
    release(answer({ actions: [{ id: 'set_unit', args: { unit: 'bytes' } }, { id: 'set_size', args: { w: 12, h: 8 } }] }))
    await pending
    expect(current.form.unit).toBe('ms')
    expect(current.place).toMatchObject({ w: '12', h: '8' })
    expect(hook().held.map((c) => c.key)).toEqual(['size'])
    expect(hook().dropped).toBe(1)
  })

  it('undoes the AI fields only: what the person changed after the AI stays', async () => {
    post.mockResolvedValue(answer({ actions: [{ id: 'set_unit', args: { unit: 'bytes' } }] }))
    await hook().run('adjust', 'bytes')
    typed({ title: 'Typed after' })
    const b = hook()
    expect(b.held.map((c) => c.key)).toEqual(['unit'])
    b.undo()
    expect(current.form.unit).toBe('')
    expect(current.form.title).toBe('Typed after')
  })

  it('lets go of a field the person changed after the AI set it: no mark, and the undo leaves it theirs', async () => {
    post.mockResolvedValue(answer({ actions: [{ id: 'set_unit', args: { unit: 'bytes' } }, { id: 'set_size', args: { w: 12, h: 8 } }] }))
    await hook().run('adjust', 'x')
    typed({ unit: 'MiB' })
    const b = hook()
    expect(b.held.map((c) => c.key)).toEqual(['size'])
    b.undo()
    expect(current.form.unit).toBe('MiB')
    expect(current.place).toMatchObject({ w: '6', h: '4' })
  })

  it('puts a field back to what it was before the first AI change, over several presses', async () => {
    post.mockResolvedValueOnce(answer({ actions: [{ id: 'set_unit', args: { unit: 'bytes' } }] }))
    await hook().run('adjust', 'bytes')
    typed({ title: 'Between' })
    post.mockResolvedValueOnce(answer({ actions: [{ id: 'set_unit', args: { unit: 'MiB' } }, { id: 'set_size', args: { w: 3, h: 3 } }] }))
    await hook().run('adjust', 'MiB')
    hook().undo()
    expect(current.form.unit).toBe('')
    expect(current.form.title).toBe('Between')
    expect(current.place).toMatchObject({ w: '6', h: '4' })
  })
})

// 8-6: the scrape targets a fix press tells the model are those of the jobs the panel's queries name once their variables are written in
describe('a fix press and the scrape targets', () => {
  const withQuery = (expr: string) => { current = { ...first, form: { ...first.form, queries: [{ refId: 'A', store: 'prometheus', expr }] } } }
  const targets = { data: { available: true, targets: [{ job: 'prod', instance: 'a:1', health: 'down', last_error: 'connection refused' }, { job: 'prod', instance: 'b:1', health: 'up' }] } }

  it('counts the job the variable stands for, not the variable\'s name', async () => {
    withQuery('up{job="$ns"}')
    post.mockResolvedValue(answer())
    other.mockResolvedValue(targets)
    await hook().run('fix_query')
    expect(other).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0][1].panel.targets).toEqual([{ job: 'prod', up: 1, down: 1, last_error: 'connection refused' }])
  })

  it('tells no target of a job the variables left unresolved, so a fix is not told a target is missing that nobody looked for', async () => {
    withQuery('up{job="$job"}')
    post.mockResolvedValue(answer())
    other.mockResolvedValue(targets)
    await hook().run('fix_query')
    expect(post.mock.calls[0][1].panel).not.toHaveProperty('targets')
  })

  it('reads them through the query cache under the key and minute of the "Why is this empty" check, so one press of each reads them once', async () => {
    other.mockResolvedValue(targets)
    const fetchQuery = vi.fn((o: { queryFn: () => Promise<unknown> }) => o.queryFn())
    const note = await readTargets({ fetchQuery } as never, 'c1', ['up{job="prod"}'])
    expect(note).toEqual([{ job: 'prod', up: 1, down: 1, last_error: 'connection refused' }])
    expect(fetchQuery.mock.calls[0][0]).toMatchObject({ queryKey: ['dashboards', 'targets', 'c1'], staleTime: 60_000 })
    expect(await readTargets({ fetchQuery } as never, 'c1', ['rate(x[5m])'])).toEqual([])
    expect(fetchQuery).toHaveBeenCalledTimes(1)
  })

  it('reads the targets for a fix press alone', async () => {
    withQuery('up{job="$ns"}')
    post.mockResolvedValue(answer())
    await hook().run('adjust', 'bytes')
    expect(other).not.toHaveBeenCalled()
  })
})

describe('what the server held back, in the editor', () => {
  const obs = { write: 'on', metrics: { state: 'on' }, logs: { state: 'on', readable: true, stores: ['loki'], names: { namespace: 'k8s_namespace_name' } }, traces: { state: 'off', readable: true } } as never
  const held = (ref: string) => ({ ref_id: ref, names: ['shop'], expr: `up{namespace="shop",q="${ref}"}`, choices: [] })

  it('sends the namespaces with a press of "Change the panel" too', async () => {
    other.mockResolvedValue({ data: [{ name: 'shop-api' }] })
    post.mockResolvedValue(answer())
    await hook({ obs }).run('adjust', 'only shop')
    expect(post.mock.calls[0][1]).toMatchObject({ namespaces: ['shop-api'] })
  })

  it('puts each held query in its own query when picked, and keeps the others', async () => {
    current = { ...first, form: { ...first.form, queries: [{ refId: 'A', store: 'prometheus', expr: '' }, { refId: 'B', store: 'prometheus', expr: '' }] } }
    other.mockResolvedValue({ data: [] })
    post.mockResolvedValue(answer({ actions: [], namespace_held: [held('A'), held('B')] }))
    await hook({ obs }).run('write_query', 'shop')
    expect(hook({ obs }).notPut?.namespaces?.map((q) => q.ref_id)).toEqual(['A', 'B'])
    await hook({ obs }).putQuery('B', held('B').expr)
    expect(current.form.queries.map((q) => q.expr)).toEqual(['', held('B').expr])
    expect(hook({ obs }).notPut?.namespaces?.map((q) => q.ref_id)).toEqual(['A'])
  })

  it('leaves a unit changed by hand while a query waits to be picked', async () => {
    current = { ...first, form: { ...first.form, unit: 'short', queries: [{ refId: 'A', store: 'prometheus', expr: '' }] } }
    other.mockResolvedValue({ data: [] })
    post.mockResolvedValue(answer({ actions: [], namespace_held: [{ ...held('A'), with: [{ id: 'set_unit', args: { unit: 'bytes' } }] }] }))
    await hook({ obs }).run('write_query', 'shop')
    typed({ unit: 'percent' })
    await hook({ obs }).putQuery('A', held('A').expr)
    expect(current.form.queries[0].expr).toBe(held('A').expr)
    expect(current.form.unit).toBe('percent')
  })

  it('leaves a unit changed by hand while the answer was awaited', async () => {
    current = { ...first, form: { ...first.form, unit: 'short', queries: [{ refId: 'A', store: 'prometheus', expr: '' }] } }
    other.mockResolvedValue({ data: [] })
    post.mockImplementationOnce(async () => {
      typed({ unit: 'percent' })
      hook({ obs })
      return answer({ actions: [], namespace_held: [{ ...held('A'), with: [{ id: 'set_unit', args: { unit: 'bytes' } }] }] })
    })
    await hook({ obs }).run('write_query', 'shop')
    await hook({ obs }).putQuery('A', held('A').expr)
    expect(current.form.unit).toBe('percent')
  })

  it('leaves a unit changed by hand while more names are read for the answer', async () => {
    current = { ...first, form: { ...first.form, unit: 'short', queries: [{ refId: 'A', store: 'prometheus', expr: '' }] } }
    other.mockResolvedValue({ data: [] })
    let asked = 0
    source.metrics.mockImplementation((async (word: string) => {
      if (word === 'queue') { asked++; typed({ unit: 'percent' }); hook({ obs }) }
      return { items: [{ name: 'up' }], truncated: true }
    }) as never)
    post.mockResolvedValue(answer({ actions: [], namespace_held: [{ ...held('A'), with: [{ id: 'set_unit', args: { unit: 'bytes' } }] }], look_for: [{ list: 'metrics', word: 'queue' }] } as never))
    await hook({ obs }).run('write_query', 'shop')
    source.metrics.mockImplementation(async () => ({ items: [{ name: 'up' }], truncated: false }))
    expect(asked).toBe(1)
    await hook({ obs }).putQuery('A', held('A').expr)
    expect(current.form.unit).toBe('percent')
  })

  it('moves the one query to the other store and asks the same words there', async () => {
    other.mockResolvedValue({ data: [] })
    post.mockResolvedValue(answer({ actions: [], store: 'logs' }))
    await hook({ obs }).run('write_query', 'error lines')
    post.mockResolvedValue(answer({ actions: [] }))
    hook({ obs }).searchIn?.('logs')
    hook({ obs })
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    expect(post.mock.calls[1][1]).toMatchObject({ task: 'write_query', text: 'error lines' })
    expect(current.form.queries[0].store).toBe('loki')
  })

  it('drops an answer that comes after the cluster was changed', async () => {
    other.mockResolvedValue({ data: [] })
    let finish: (v: unknown) => void = () => {}
    post.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    const running = hook({ obs }).run('write_query', 'x')
    await vi.waitFor(() => expect(post).toHaveBeenCalled())
    hook({ obs, cluster: 'c2', scopeCluster: 'c2' })
    finish(answer())
    await running
    expect(setDraft).not.toHaveBeenCalled()
  })

  // one press held until `finish`; the draft is changed while it is awaited
  const awaited = async (task: 'write_query' | 'adjust' | 'explain_panel', meanwhile: () => void) => {
    other.mockResolvedValue({ data: [] })
    let finish: (v: unknown) => void = () => {}
    post.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    const running = hook({ obs }).run(task, 'x')
    await vi.waitFor(() => expect(post).toHaveBeenCalled())
    meanwhile()
    hook({ obs })
    return async (over: Partial<AssistAnswer>) => { finish(answer(over)); await running }
  }
  const addB = () => typed({ queries: [...current.form.queries, { refId: 'B', store: 'prometheus', expr: '' }] })
  const moveA = () => typed({ queries: [{ refId: 'A', store: 'loki', expr: '{app="a"}' }] })

  it('keeps the answer when a query was added while it was awaited', async () => {
    const finish = await awaited('adjust', addB)
    await finish({ say: 'Done.', actions: [{ id: 'set_unit', args: { unit: 'bytes' } }, { id: 'set_query', args: { ref_id: 'A', expr: 'sum(up)' } }] })
    expect(current.form.unit).toBe('bytes')
    expect(current.form.queries.map((q) => q.expr)).toEqual(['sum(up)', ''])
    expect(hook({ obs }).say).toBe('Done.')
    expect(hook({ obs }).notices).toEqual([])
  })

  it('keeps an explanation when the queries changed while it was awaited', async () => {
    const finish = await awaited('explain_panel', moveA)
    await finish({ say: 'It is the rate.', actions: [] })
    expect(hook({ obs }).explanation).toBe('It is the rate.')
  })

  it('leaves out only what was for a query whose store changed, and says so', async () => {
    const finish = await awaited('adjust', moveA)
    await finish({ actions: [{ id: 'set_unit', args: { unit: 'bytes' } }, { id: 'set_query', args: { ref_id: 'A', expr: 'sum(up)' } }], store: 'logs' })
    expect(current.form.unit).toBe('bytes')
    expect(current.form.queries[0].expr).toBe('{app="a"}')
    expect(hook({ obs }).notPut).toBeNull()
    expect(hook({ obs }).notices.map((n) => n.key)).toEqual(['storeMoved'])
  })

  it('says that an answer of another cluster was not used', async () => {
    other.mockResolvedValue({ data: [] })
    let finish: (v: unknown) => void = () => {}
    post.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    const running = hook({ obs }).run('write_query', 'x')
    await vi.waitFor(() => expect(post).toHaveBeenCalled())
    hook({ obs, cluster: 'c2', scopeCluster: 'c2' })
    finish(answer())
    await running
    expect(hook({ obs, cluster: 'c2', scopeCluster: 'c2' }).notices.map((n) => n.key)).toEqual(['clusterMoved'])
  })

  it.each([['fix_query', undefined], ['fix_query', 'n'.repeat(65)], ['write_query', 'n'.repeat(65)]] as const)('asks no model for %s on a query whose name is past 64 characters', async (task, ref) => {
    const long = 'n'.repeat(65)
    current = { ...first, form: { ...first.form, queries: [{ refId: long, store: 'prometheus', expr: 'down' }, { refId: 'A', store: 'prometheus', expr: 'up' }] } }
    await hook({ obs }).run(task, 'x', {}, ref ? { ref } : undefined)
    expect(post).not.toHaveBeenCalled()
    expect(hook({ obs }).notices.map((n) => n.key)).toEqual(['nameTooLong'])
    expect(hook({ obs }).busy).toBe(false)
  })

  it.each([['n'.repeat(65), 'A'], ['A', 'n'.repeat(64)]])('asks for the query pressed when its name is taken', async (other_, ref) => {
    current = { ...first, form: { ...first.form, queries: [{ refId: other_, store: 'prometheus', expr: 'down' }, { refId: ref, store: 'prometheus', expr: 'up' }] } }
    post.mockResolvedValue(answer())
    await hook({ obs }).run('fix_query', 'x', {}, { ref })
    expect(post).toHaveBeenCalledTimes(1)
  })

  const kept = { ref_id: 'A', names: ['shop'], named: ['shop-api'], unseen: false, choices: [{ name: 'shop-api', expr: 'up{namespace="shop-api"}' }] }

  it('puts the query in, says the name was kept, and swaps it on a press', async () => {
    other.mockResolvedValue({ data: [{ name: 'shop-api' }] })
    post.mockResolvedValue(answer({ say: 'Done.', actions: [{ id: 'set_query', args: { ref_id: 'A', expr: 'up{namespace="shop"}' } }], namespace_kept: [kept] }))
    await hook({ obs }).run('write_query', 'shop-api pods')
    expect(current.form.queries[0].expr).toBe('up{namespace="shop"}')
    expect(hook({ obs }).say).toBe('Done.')
    expect(hook({ obs }).notPut?.kept).toEqual([kept])
    await hook({ obs }).putQuery('A', kept.choices[0].expr)
    expect(current.form.queries[0].expr).toBe('up{namespace="shop-api"}')
    expect(hook({ obs }).notPut).toBeNull()
  })

  it('says nothing was kept of a query the draft did not take', async () => {
    other.mockResolvedValue({ data: [] })
    current = { ...first, form: { ...first.form, queries: [{ refId: 'A', store: 'loki', expr: '' }] } }
    post.mockResolvedValue(answer({ actions: [{ id: 'set_query', args: { ref_id: 'A', expr: 'sum(up)' } }], namespace_kept: [kept] }))
    await hook({ obs }).run('write_query', 'shop-api pods')
    expect(hook({ obs }).notPut).toBeNull()
  })

  it('does not offer a held query of another language', async () => {
    other.mockResolvedValue({ data: { values: [] } })
    current = { ...first, form: { ...first.form, queries: [{ refId: 'A', store: 'loki', expr: '' }] } }
    post.mockResolvedValue(answer({ actions: [], namespace_held: [held('A')] }))
    await hook({ obs }).run('write_query', 'shop')
    expect(hook({ obs }).notPut?.namespaces ?? []).toEqual([])
    expect(hook({ obs }).notices.map((n) => n.key)).toEqual(['otherLanguage'])
  })

  it('offers no other store once the tries are used up', async () => {
    other.mockResolvedValue({ data: [] })
    post.mockResolvedValue(answer({ store: 'logs', tries: 3 }))
    await hook({ obs }).run('write_query', 'error lines')
    expect(hook({ obs }).notPut?.store).toBe('logs')
    expect(hook({ obs }).searchIn).toBeUndefined()
  })

  it('counts the request without the namespace names, which the model is not given', async () => {
    other.mockResolvedValue({ data: [] })
    post.mockResolvedValue(answer())
    await hook({ obs }).run('write_query', 'x')
    const without = hook({ obs }).estimate
    fakeUnmount()
    current = first
    other.mockResolvedValue({ data: Array.from({ length: 300 }, (_, i) => ({ name: `team-space-${i}` })) })
    await hook({ obs }).run('write_query', 'x')
    expect(hook({ obs }).estimate).toBe(without)
  })
})

describe('what a press in the editor sends of the screen', () => {
  const told = () => hook().told?.map((n) => n.id)

  it('sends the zone, what was drawn and the state of the name list', async () => {
    post.mockResolvedValue(answer())
    await hook({ timeZone: 'Asia/Seoul', drawn: { series: 2 } }).run('adjust', 'as bars')
    // the labels are of the box's metric alone, not of the listed `up`: said to be a part
    expect(post.mock.calls[0][1].facts).toMatchObject({ time_zone: 'Asia/Seoul', drawn: { series: 2 }, lists: [{ of: 'metrics', state: 'ok' }, { of: 'labels', state: 'ok', cut: true }] })
  })

  it('reads the AI’s names on a count of their own, not the builder’s', async () => {
    const own = { ...source, metrics: vi.fn(async () => ({ items: [{ name: 'own_up' }], truncated: false })) }
    post.mockResolvedValue(answer())
    source.metrics.mockClear()
    await hook({ source: { ...source, forAI: () => own } as never }).run('write_query', 'up')
    expect(own.metrics).toHaveBeenCalled()
    expect(source.metrics).not.toHaveBeenCalled()
  })

  it('says there is no store rather than that a read failed', async () => {
    source.metrics.mockImplementation((async () => ({ items: [], truncated: false, missing: true })) as never)
    post.mockResolvedValue(answer())
    await hook().run('write_query', 'up')
    expect(post.mock.calls[0][1].facts.lists[0]).toMatchObject({ state: 'none' })
    expect(told()).toContain('no_store')
  })
})

describe('what no test held of an editor press', () => {
  const obs = { write: 'on', metrics: { state: 'on', shared: false }, logs: { state: 'off', stores: [], names: { namespace: 'ns' } }, traces: { state: 'on', stores: ['jaeger'], metricsQuery: false } } as never

  it('sends the store kinds, and that the first query drew nothing', async () => {
    other.mockResolvedValue({ data: { namespaces: [] } })
    post.mockResolvedValue(answer())
    await hook({ obs, empty: true, drawn: { series: 3 } }).run('fix_query')
    const { facts } = post.mock.calls[0][1]
    expect(facts.stores).toEqual([{ signal: 'metrics', kind: 'prometheus' }, { signal: 'traces', kind: 'jaeger', metrics_query: false }])
    expect(facts.result).toEqual({ ref: 'A', rows: 0 })
    expect(facts).not.toHaveProperty('drawn')
  })

  it('says whose namespaces the names of a restricted person are of', async () => {
    source.metrics.mockImplementation((async () => ({ items: [{ name: 'up' }], truncated: false, namespaces: ['shop'] })) as never)
    post.mockResolvedValue(answer())
    await hook().run('write_query', 'up')
    source.metrics.mockImplementation(async () => ({ items: [{ name: 'up' }], truncated: false }))
    expect(hook().told).toContainEqual({ id: 'own_namespaces', args: { names: ['shop'] } })
  })
})

describe('the editor after an older server or an undo', () => {
  const keys = () => hook().notices.map((n) => n.key)

  it('says the namespace was not checked when the server took no namespace list', async () => {
    post.mockRejectedValueOnce(Object.assign(new Error('422'), { response: { status: 422 } }))
    post.mockResolvedValue(answer({ actions: [{ id: 'set_query', args: { ref_id: 'A', expr: 'up{namespace="shop"}' } }] }))
    other.mockResolvedValue({ data: { namespaces: [{ name: 'shop' }] } })
    const obs = { write: 'on', metrics: { state: 'on', shared: false }, logs: { state: 'off', stores: [], names: { namespace: 'ns' } }, traces: { state: 'off' } } as never
    await hook({ obs }).run('write_query', 'up of shop')
    expect(post.mock.calls[1][1]).not.toHaveProperty('namespaces')
    expect(keys()).toContain('namespaceUnread')
  })

  it('takes what was said of the query away with the undo', async () => {
    post.mockResolvedValue(answer({ notices: [{ id: 'other_namespace', args: { name: 'a', chosen: 'b' } }] } as never))
    await hook().run('fix_query')
    expect(hook().told?.map((n) => n.id)).toContain('other_namespace')
    hook().undo()
    expect(hook().told).toEqual([])
    expect(keys()).toEqual([])
  })

  it('answers the metric question from the store the query names', async () => {
    const named = { ...source, metrics: vi.fn(async () => ({ items: [{ name: 'second_up' }], truncated: false })) }
    current = { ...first, form: { ...first.form, queries: [{ refId: 'A', store: 'prometheus', source: 'second', expr: '' }] } }
    const got = await hook({ sourceFor: () => ({ source: named as never }) }).loadNames!('metric', 'up')
    expect(got.items).toEqual(['second_up'])
  })
})

describe('a panel whose queries read more than one store', () => {
  type List = { of: string; ref?: string; state: string; names?: string[] }
  const lists = (n = -1) => (post.mock.calls.at(n)![1] as { facts: { lists: List[] } }).facts.lists
  const named = (name: string, truncated = false) => ({ ...source, metrics: vi.fn(async () => ({ items: [{ name }], truncated })) })
  beforeEach(() => { source.metrics.mockImplementation(async () => ({ items: [{ name: 'up' }], truncated: false })) })
  const holds = (queries: EditorDraft['form']['queries'], change: Partial<EditorDraft> = {}) => { current = { ...first, ...change, form: { ...first.form, queries } } }

  it('reads each metrics query’s names from the store that query names', async () => {
    post.mockResolvedValue(answer())
    const second = named('second_up')
    holds([{ refId: 'A', store: 'prometheus', expr: '' }, { refId: 'B', store: 'prometheus', source: 'second', expr: '' }])
    await hook({ sourceFor: () => ({ source: second as never }) }).run('write_query', 'is it up')
    expect(post.mock.calls[0][1]).toMatchObject({ metrics: ['up'] })
    expect(lists().find((l) => l.ref === 'B')).toMatchObject({ of: 'metrics', names: ['second_up'] })
  })

  it('says the metric names are the metrics query’s, not those of the log query before it', async () => {
    post.mockResolvedValue(answer())
    other.mockResolvedValue({ data: { values: ['app'] } })
    holds([{ refId: 'A', store: 'loki', expr: '' }, { refId: 'B', store: 'prometheus', expr: '' }])
    await hook().run('write_query', 'is it up')
    expect(lists().filter((l) => l.of === 'metrics').map((l) => l.ref)).toEqual(['B'])
  })

  it('looks for a word in the store of the query the list was of, and says none was found only when that store was read', async () => {
    post.mockResolvedValue(answer({ actions: [], look_for: [{ list: 'labels', word: 'tenant' }] } as never))
    let words = 0
    other.mockImplementation(async (path: string, c?: { params?: { levels?: string } }) => {
      if (!String(path).includes('/logsearch/labels')) return { data: {} }
      // the read of the log query's levels is no read of its label names
      if (c?.params?.levels) return { data: { values: [] } }
      words += 1
      return { data: { values: words > 1 ? ['app', 'tenant_id'] : ['app'], truncated: true } }
    })
    holds([{ refId: 'A', store: 'prometheus', expr: 'up' }, { refId: 'B', store: 'loki', expr: '' }])
    await hook().run('write_query', 'lines of a tenant')
    const told = hook().told ?? []
    expect(told.map((n) => n.id)).not.toContain('names_none')
    const offer = told.find((n) => n.id === 'names_found')!
    expect(offer.args).toMatchObject({ names: ['tenant_id'] })
    post.mockResolvedValue(answer())
    offer.action!.run()
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    // the found name is query B's, so it stays out of the names of the first query's store
    expect((post.mock.calls[1][1] as { labels: string[] }).labels).toEqual(['namespace', 'pod'])
    expect(lists().find((l) => l.ref === 'B')?.names).toContain('tenant_id')
  })

  it('tells the model that the label names of the metric were not received', async () => {
    source.labelNames.mockResolvedValueOnce({ items: [], truncated: false, failed: 'timeout' } as never)
    post.mockResolvedValue(answer())
    await hook().run('fix_query')
    expect(lists()).toContainEqual(expect.objectContaining({ of: 'labels', ref: 'A', state: 'failed' }))
  })

  it('checks a level filter with the variables written in and over the panel’s own range', async () => {
    const levels = (lines: number) => ({ lines, with_level: lines, name: 'level', kind: 'label', values: [], metadata_names: [], filters: { error: '| level="error"' }, text_filters: { error: '|= "error"' }, unclassified: [], failed: '' })
    other.mockImplementation(async (_p: string, c?: { params?: { levels?: string } }) => ({ data: { values: ['app'], ...(c?.params?.levels ? { levels: levels(9) } : {}) } }))
    post.mockResolvedValue(answer({ actions: [{ id: 'set_query', args: { ref_id: 'A', expr: '{namespace="$ns"} | level="error"' } }] }))
    holds([{ refId: 'A', store: 'loki', expr: '' }], { time: { from: 'now-24h', to: 'now' } })
    await hook().run('write_query', 'errors')
    const read = other.mock.calls.map((c) => c[1]?.params as Record<string, string>).find((p) => p?.levels === 'only')!
    expect(read.q).toBe('{namespace="prod"} | level="error"')
    expect(Date.parse(read.end) - Date.parse(read.start)).toBe(24 * 3_600_000)
    // the panel keeps its variable
    expect(current.form.queries[0].expr).toBe('{namespace="$ns"} | level="error"')
  })

  it.each([['is sent empty', (_: string) => ''], ['stays as it was written', (e: string) => e]])('does not say there are no lines of a query whose variable could not be written in: it %s', async (_, left) => {
    const levels = { lines: 0, with_level: 0, name: 'level', kind: 'label', values: [], metadata_names: [], filters: { error: '| level="error"' }, text_filters: {}, unclassified: [], failed: '' }
    other.mockImplementation(async (_p: string, c?: { params?: { levels?: string } }) => ({ data: { values: ['app'], ...(c?.params?.levels ? { levels: { ...levels, lines: c.params.levels === 'only' ? 0 : 9, with_level: 9 } } : {}) } }))
    post.mockResolvedValue(answer({ actions: [{ id: 'set_query', args: { ref_id: 'A', expr: '{namespace="$ns"} | level="error"' } }] }))
    holds([{ refId: 'A', store: 'loki', expr: '' }])
    // a textbox's value stands for the name, or the panel does not send the query: nothing was read of it
    resolveQueries.mockImplementation((qs) => qs.map((q) => ({ ...q, expr: (q.expr ?? '').includes('$') ? left(q.expr ?? '') : q.expr ?? '' })))
    await hook().run('write_query', 'errors')
    resolveQueries.mockImplementation((qs) => qs.map((q) => ({ ...q, expr: (q.expr ?? '').replace('$ns', 'prod') })))
    expect(hook().told?.map((n) => n.id)).not.toContain('no_lines')
  })

  it('takes the names found in one cluster away when the cluster changes', async () => {
    source.metrics.mockImplementation((async (w: string) => ({ items: [{ name: w === 'queue' ? 'jobs_queue_depth' : 'up' }], truncated: true })) as never)
    post.mockResolvedValue(answer({ actions: [], look_for: [{ list: 'metrics', word: 'queue' }] } as never))
    matrix.value = { c1: ALL, c2: ALL }
    await hook().run('write_query', 'depth')
    expect(hook().told?.map((n) => n.id)).toContain('names_found')
    hook({ cluster: 'c2' })
    expect(hook({ cluster: 'c2' }).told ?? []).toEqual([])
    source.metrics.mockImplementation(async () => ({ items: [{ name: 'up' }], truncated: false }))
  })
})

describe('the answer card and the two ways of writing', () => {
  const good = { ...first, form: { ...first.form, queries: [{ refId: 'A', store: 'prometheus', expr: 'up{job="old"}' }] } }
  const sent = (n = -1) => post.mock.calls.at(n)?.[1] as { panel: { queries: { expr: string }[] }; facts: Record<string, unknown> }

  it('speaks of the query it put in, with what was there before, until the draft holds another', async () => {
    current = good
    post.mockResolvedValue(answer())
    await hook({ error: '' }).run('write_query', 'cpu rate')
    expect(hook().card).toMatchObject({ ref: 'A', query: 'rate(cpu[5m])', before: 'up{job="old"}', said: 'cpu rate' })
    typed({ queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] })
    expect(hook().card).toBeNull()
  })

  it('tells a fix from the card about the card\'s query: its words, why it is empty and what was not kept of it', async () => {
    current = { ...first, form: { ...first.form, queries: [{ refId: 'A', store: 'prometheus', expr: 'up{job="a"}' }, { refId: 'B', store: 'loki', expr: '' }] } }
    const why = (query: string, kind: string): [unknown[], unknown] => [['dashboards', 'why-conditions', 'c1', '', '', '', '', query, new Date(1000).toISOString(), new Date(100_000).toISOString()], { kind }]
    whys.value = [why('up{job="a"}', 'noLines'), why('{app="b"}', 'together')]
    const set = (ref: string, expr: string) => answer({ actions: [{ id: 'set_query', args: { ref_id: ref, expr } }] })
    post.mockResolvedValueOnce(set('A', 'up{job="a2"}'))
    await hook().run('fix_query')
    post.mockResolvedValueOnce(set('B', '{app="b"}'))
    await hook().run('write_query', 'lines of b')
    post.mockResolvedValueOnce(answer())
    await hook({ empty: true }).run('fix_query', '', {}, { ref: 'B' })
    expect(sent().facts).toMatchObject({ made_from: 'lines of b', result: { ref: 'B', rows: 0, why: 'each condition matches alone, none match together' } })
    // what was tried for query A is none of B's
    expect(sent().facts.tried).toBeUndefined()
  })

  it('tells a fix of an empty query which filter value the store does not have, without a press of "Why is it empty?"', async () => {
    other.mockImplementation(async (_url: string, o?: { params?: { label?: string } }) => ({ data: { available: true, values: o?.params?.label === 'namespace' ? ['shop-prod', 'billing'] : [], names: ['namespace'], metrics: [] } }))
    current = { ...first, form: { ...first.form, queries: [{ refId: 'A', store: 'prometheus', expr: 'up{namespace="shop"}' }] } }
    post.mockResolvedValue(answer())
    await hook({ empty: true, error: '' }).run('fix_query')
    expect(sent().facts).toMatchObject({ result: { rows: 0, why: 'namespace="shop" is not among the values of namespace in the time range shown. It may be right and have had no data yet.' } })
  })

  it('says the metrics store is shared when a name is missing from a metric query, whichever query stands first, and of no other', async () => {
    const obs = { write: 'on', metrics: { state: 'on', shared: true }, logs: { state: 'on', stores: ['loki'], names: { namespace: 'k8s_ns' } }, traces: { state: 'off' } } as never
    other.mockImplementation(async (path: string) => (String(path).includes('/cluster/namespaces') ? { data: [{ name: 'a' }] } : { data: { values: [] } }))
    const queries = [{ refId: 'A', store: 'loki', expr: '' }, { refId: 'B', store: 'prometheus', expr: '' }]
    const written = async (ref: string, expr: string) => {
      current = { ...first, form: { ...first.form, queries } }
      post.mockResolvedValueOnce(answer({ actions: [{ id: 'set_query', args: { ref_id: ref, expr } }], namespace_unchecked: ['zz'] } as never))
      await hook({ obs }).run('write_query', 'pods of zz')
      return hook({ obs }).notices.map((n) => n.key)
    }
    expect(await written('B', 'up{namespace="zz"}')).toContain('namespaceShared')
    expect(await written('A', '{k8s_ns="zz"}')).not.toContain('namespaceShared')
  })

  it('writes a new query without the one there, and refines it with the words that made it', async () => {
    current = good
    post.mockResolvedValue(answer())
    await hook({ error: '' }).run('write_query', 'cpu rate', {}, { fresh: true })
    expect(sent().panel.queries[0].expr).toBe('')
    expect(hook().card?.before).toBeUndefined()
    post.mockResolvedValue(answer({ actions: [{ id: 'set_query', args: { ref_id: 'A', expr: 'sum(rate(cpu[5m]))' } }] }))
    await hook({ error: '' }).run('write_query', 'add them up', {}, { refine: true })
    expect(sent().panel.queries[0].expr).toBe('rate(cpu[5m])')
    expect(sent().facts.made_from).toBe('cpu rate')
    expect(hook().card).toMatchObject({ before: 'rate(cpu[5m])', query: 'sum(rate(cpu[5m]))' })
    expect(post).toHaveBeenCalledTimes(2)
  })
})

describe('what the screen adds to a query answer', () => {
  const queryAs = (expr: string) => ({ id: 'set_query' as const, args: { ref_id: 'A', expr } })
  const offer = { ref_id: 'A', name: 'reef', label: 'app', was: 'up{app="reef"}', expr: 'up{namespace="reef"}' }

  it('offers the namespace label only while the query returned nothing and stands as written', async () => {
    post.mockResolvedValue(answer({ actions: [queryAs(offer.was)], namespace_elsewhere: [offer] }))
    await hook().run('write_query', 'errors of reef')
    expect(hook({ empty: true }).notPut?.elsewhere).toEqual([offer])
    expect(hook().notPut).toBeNull()
    typed({ queries: [{ ...current.form.queries[0], expr: 'up' }] })
    expect(hook({ empty: true }).notPut).toBeNull()
  })

  const thresholds = (value: number) => answer({ actions: [{ id: 'set_thresholds', args: { steps: [{ color: 'state-ok' }, { value, color: 'state-crit' }] } }] })
  const steps = () => current.form.steps.map((s) => s.value).join()

  it('writes a said percentage as a fraction on a panel of fractions, and says which', async () => {
    current = { ...first, form: { ...first.form, unit: 'percentunit' } }
    post.mockResolvedValue(thresholds(1))
    await hook().run('adjust', 'red above 1%')
    expect(steps()).toContain('0.01')
    expect(hook().notices).toContainEqual({ key: 'thresholdsScaled', params: { from: '1', to: '0.01' } })
  })

  it('leaves the numbers on a panel with no unit and offers fractions far above the values drawn, which a press puts in', async () => {
    post.mockResolvedValue(thresholds(80))
    await hook({ drawnValues: { min: 0, max: 40 } }).run('adjust', 'red above 80%')
    expect(steps()).toContain('80')
    expect(hook().told).toEqual([])
    post.mockResolvedValue(thresholds(80))
    await hook({ drawnValues: { min: 0, max: 0.05 } }).run('adjust', 'red above 80%')
    expect(steps()).toContain('80')
    const far = hook().told!.find((n) => n.id === 'thresholds_far')!
    far.action!.run()
    expect(steps()).toContain('0.8')
    expect(hook().told!.some((n) => n.id === 'thresholds_far')).toBe(false)
    hook().undo()
    expect(steps()).not.toContain('0.8')
  })

  it('names a filter value the store does not have after a fix of a query that found nothing', async () => {
    current = { ...first, form: { ...first.form, queries: [{ refId: 'A', store: 'loki', expr: '{app="kelp"}' }] } }
    post.mockResolvedValue(answer({ actions: [] }))
    other.mockImplementation(async (_url: string, o?: { params?: { label?: string } }) => ({ data: { values: o?.params?.label ? ['kelp-web'] : ['app'] } }))
    await hook({ empty: true, error: '' }).run('fix_query')
    expect(hook({ empty: true }).notPut?.values?.map((v) => [v.value, v.choices[0].name])).toEqual([['kelp', 'kelp-web']])
  })
})
