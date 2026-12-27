import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const post = vi.hoisted(() => vi.fn())
const get = vi.hoisted(() => vi.fn(async () => ({ data: [{ name: 'shop-api' }, { name: 'web' }] })))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: { permissions_matrix: { c1: ['ai.tool.dashboards_assist', 'resource.dashboard.read', 'resource.dashboard.write'] } } }),
  useQueryClient: () => ({ getQueryData: () => undefined, fetchQuery: (o: { queryFn: () => Promise<unknown> }) => o.queryFn() }),
}))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useAIState: () => 'on' }))
vi.mock('@/services/api', () => ({ api: { me: () => undefined } }))
vi.mock('@/services/api/client', () => ({ client: { post, get } }))
vi.mock('@/utils/uiLang', () => ({ uiLang: () => 'en' }))

import { panelForm } from '../edit/draft'
import type { AssistAnswer, EditorDraft } from './assist'
import { applyActions } from './assist'
import { UNREADABLE_ANSWER, useAssist, type AssistInput } from './useAssist'

// What the panel editor's help says of what it could not read or did not put in.

const draftOf = (queries: EditorDraft['form']['queries']): EditorDraft => ({ form: panelForm({ kind: 'timeseries', queries }), place: { section: 0, x: '0', y: '0', w: '6', h: '4' }, time: { from: 'now-1h', to: 'now' } })
let current: EditorDraft
const set = (expr: string) => ({ id: 'set_query' as const, args: { ref_id: 'A', expr } })
const reply = (over: Partial<AssistAnswer> & Record<string, unknown> = {}) => ({ data: { say: 'I set it.', actions: [set('up')], ask: [], dropped: [], tries: 1, ...over } })
const source = {
  metrics: vi.fn(async (): Promise<{ items: { name: string }[]; truncated: boolean; failed?: string }> => ({ items: [{ name: 'up' }], truncated: false })),
  labelNames: vi.fn(async (): Promise<{ items: string[]; truncated: boolean; failed?: string }> => ({ items: ['pod'], truncated: false })),
  labelValues: vi.fn(), reads: () => 0,
}
const input = (): AssistInput => ({
  cluster: 'c1', scopeCluster: 'c1', dashboardId: 'd1', draft: current, setDraft: (d) => { current = d }, suggested: [], error: '', empty: false,
  source: source as never, window: null, panel: { title: 'CPU', unit: '' },
  obs: { write: 'on', metrics: { state: 'on', shared: true }, logs: { state: 'on', readable: true, stores: ['loki'], names: { namespace: 'ns' } }, traces: { state: 'off', readable: true } } as never,
})
const hook = () => fakeRender(() => useAssist(input()))

beforeEach(() => {
  fakeUnmount()
  post.mockReset()
  post.mockResolvedValue(reply())
  source.metrics.mockClear()
  source.labelNames.mockClear()
  current = draftOf([{ refId: 'A', expr: 'rate(cpu_total[5m])' }])
})

describe('the panel editor\'s help says what it knows', () => {
  it('P53: says the metric names or the label names could not be read, each alone', async () => {
    for (const which of [source.metrics, source.labelNames]) {
      which.mockResolvedValueOnce({ items: [], truncated: false, failed: '500' })
      await hook().run('write_query', 'restarts')
      expect(hook().notices).toEqual([{ key: 'namesUnread', params: { reason: '500' } }])
    }
  })

  it('P52: a namespace question is answered from the cluster\'s namespaces, a failed read with why', async () => {
    expect(await hook().loadNames!('namespace', 'sh')).toEqual({ items: ['shop-api'], truncated: false })
    get.mockRejectedValueOnce(new Error('refused'))
    await expect(hook().loadNames!('namespace', '')).rejects.toThrow('refused')
  })

  it('sends a metric list that was not read as failed, not as a list with nothing in it', async () => {
    source.metrics.mockResolvedValueOnce({ items: [], truncated: false, failed: '502' })
    await hook().run('write_query', 'restarts')
    const sent = post.mock.calls.at(-1)?.[1] as { facts: { lists: { of: string; state: string }[] } }
    expect(sent.facts.lists.find((l) => l.of === 'metrics')).toMatchObject({ state: 'failed' })
  })

  it('writes nothing into the panel when the answer proposes nothing', async () => {
    post.mockResolvedValue(reply({ say: 'This screen reads metrics only.', actions: [] }))
    const setDraft = vi.fn()
    const only = () => fakeRender(() => useAssist({ ...input(), setDraft }))
    await only().run('write_query', 'lines with a timeout')
    expect(setDraft).not.toHaveBeenCalled()
    expect(only().say).toBe('This screen reads metrics only.')
  })

  it('offers every namespace to the choice: one past the first two hundred is found by typing it', async () => {
    const many = Array.from({ length: 250 }, (_, i) => ({ name: `team-${String(i).padStart(3, '0')}` }))
    get.mockResolvedValueOnce({ data: many }).mockResolvedValueOnce({ data: many })
    expect(await hook().loadNames!('namespace', '')).toMatchObject({ truncated: true })
    expect(await hook().loadNames!('namespace', 'team-249')).toEqual({ items: ['team-249'], truncated: false })
  })

  it('an answer that could not be read is a failure for an explanation too', async () => {
    post.mockResolvedValue(reply({ say: '', actions: [], invalid: true }))
    await hook().run('explain_panel')
    expect(hook().failure).toBe('unreadable_answer')
  })

  it('checks the syntax of a query that names no store (defect A)', () => {
    const done = applyActions(current, [set('sum(rate(x[5m])')], { suggested: [] })
    expect(done.refused.map((r) => r.reason)).toEqual(['query_syntax'])
  })

  it('does not count an answer it did not put in, nor show its sentence', async () => {
    post.mockResolvedValue(reply({ actions: [set('sum(rate(x[5m])')] }))
    await hook().run('write_query', 'x')
    expect(hook()).toMatchObject({ tries: 0, say: '' })
    post.mockResolvedValue(reply())
    await hook().run('write_query', 'x')
    expect(hook()).toMatchObject({ tries: 1, say: 'I set it.' })
  })

  it('looks a name the server could not check up in the whole list, and says the store is shared', async () => {
    post.mockResolvedValue(reply({ namespace_unchecked: ['web', 'gone'] }))
    await hook().run('write_query', 'x')
    expect(hook().notices).toEqual([{ key: 'namespaceNotListed', params: { name: 'gone' } }, { key: 'namespaceShared', params: {} }])
  })

  it('keeps what was held when a query is added, and puts in what came with the query chosen', async () => {
    const held = { ref_id: 'A', names: ['gone'], expr: 'up{namespace="gone"}', choices: [], with: [{ id: 'set_unit', args: { unit: 'bytes' } }] }
    post.mockResolvedValue(reply({ actions: [], namespace_held: [held] as never }))
    await hook().run('write_query', 'x')
    current = draftOf([...current.form.queries, { refId: 'B', expr: 'up' }])
    hook()
    expect(hook().notPut?.namespaces).toHaveLength(1)
    await hook().putQuery('A', 'up{namespace="web"}')
    expect(current.form.queries[0].expr).toBe('up{namespace="web"}')
    expect(current.form.unit).toBe('bytes')
    expect(hook().tries).toBe(1)
  })

  it('says a name was kept only while the query is as it was put in', async () => {
    post.mockResolvedValue(reply({ actions: [set('up{namespace="web"}')], namespace_kept: [{ ref_id: 'A', names: ['web'], named: [], unseen: false, choices: [] }] }))
    await hook().run('write_query', 'x')
    expect(hook().notPut?.kept).toHaveLength(1)
    current = draftOf([{ refId: 'A', expr: 'up' }])
    expect(hook().notPut).toBeNull()
  })

  it('drops the sentence with the query of a store the panel left', async () => {
    let done: (v: unknown) => void = () => undefined
    post.mockReturnValue(new Promise((r) => { done = r }))
    const running = hook().run('write_query', 'x')
    await vi.waitFor(() => expect(post).toHaveBeenCalled())
    current = draftOf([{ refId: 'A', store: 'loki', expr: '' }])
    hook()
    done(reply())
    await running
    expect(hook().say).toBe('')
    expect(hook().notices.map((n) => n.key)).toContain('storeMoved')
  })

  const said = () => ({ say: hook().say, dropped: hook().dropped })

  it('does not show the sentence of an answer whose change was dropped', async () => {
    post.mockResolvedValue(reply({ say: 'I set the unit to bytes.', actions: [], dropped: [{ id: 'set_unit', reason: 'bad_args' }] }))
    await hook().run('adjust', 'bytes')
    expect(said()).toEqual({ say: '', dropped: 1 })
  })

  it('holds a query with a name in angle brackets and puts it in on a press; a masked value has no button', async () => {
    const pod = 'up{pod="<pod>"}'
    post.mockResolvedValue(reply({ actions: [set(pod)] }))
    await hook().run('write_query', 'x')
    expect(current.form.queries[0].expr).toBe('rate(cpu_total[5m])')
    expect(hook()).toMatchObject({ say: '', tries: 0, notPut: { fill: [{ ref_id: 'A', names: ['<pod>'], expr: pod }] } })
    await hook().putQuery('A', pod)
    expect(current.form.queries[0].expr).toBe(pod)
    expect(hook()).toMatchObject({ tries: 1, notPut: null })
    post.mockResolvedValue(reply({ actions: [set('up{pod="<REDACTED:token>"}')] }))
    await hook().run('write_query', 'x')
    expect(hook().notPut).toBeNull()
  })

  it.each([
    ['an object', {}], ['a null in the list', [null]], ['no args', [{ id: 'set_unit' }]], ['a query with no args', [{ id: 'set_query' }]],
    ['another query', [{ id: 'set_query', args: { ref_id: 'A', expr: 'other' } }]], ['an unknown id', [{ id: 'nope', args: {} }]], ['none', null],
  ])('puts the chosen query in when what came with it is %s', async (_, came) => {
    post.mockResolvedValue(reply({ actions: [], namespace_held: [{ ref_id: 'A', names: ['gone'], expr: 'up{namespace="gone"}', choices: [], with: came }] as never }))
    await hook().run('write_query', 'x')
    await hook().putQuery('A', 'up{namespace="web"}')
    expect(current.form.queries[0].expr).toBe('up{namespace="web"}')
  })

  it('keeps offering a held query the draft refuses for its syntax', async () => {
    post.mockResolvedValue(reply({ actions: [], namespace_held: [{ ref_id: 'A', names: ['gone'], expr: 'sum(x', choices: [] }] as never }))
    await hook().run('write_query', 'x')
    await hook().putQuery('A', 'sum(x')
    expect(hook().syntaxRefused).not.toBeNull()
    expect(hook().notPut?.namespaces).toHaveLength(1)
  })

  it('says the list was not read, not that it was cut', async () => {
    get.mockRejectedValue(new Error('403'))
    post.mockResolvedValue(reply({ namespace_unchecked: ['gone'] }))
    await hook().run('write_query', 'x')
    expect(hook().notices).toEqual([{ key: 'namespaceUnread', params: {} }])
    get.mockResolvedValue({ data: [] })
  })

  it('speaks of a cut list of names only when a query was proposed, and once', async () => {
    const cut = { items: [{ name: 'up' }], truncated: true }
    source.metrics.mockResolvedValueOnce(cut)
    post.mockResolvedValue(reply({ actions: [{ id: 'set_unit', args: { unit: 'bytes' } }] }))
    await hook().run('adjust', '')
    expect(hook().told).toEqual([])
    source.metrics.mockResolvedValueOnce(cut)
    post.mockResolvedValue(reply({ actions: [], notices: [{ id: 'list_cut' }] }))
    await hook().run('write_query', '')
    expect(hook().told).toEqual([{ id: 'list_cut' }, { id: 'nothing_done' }])
  })

  it('says nothing was changed under a sentence that only says what it will do, or none', async () => {
    for (const say of ['I will change the title.', '']) {
      post.mockResolvedValue(reply({ say, actions: [] }))
      await hook().run('adjust', 'x')
      expect(hook().told).toEqual([{ id: 'nothing_done' }])
    }
    post.mockResolvedValue(reply({ say: 'Which?', actions: [], ask: [{ field: 'namespace', question: '' }] }))
    await hook().run('adjust', 'x')
    expect(hook().told).toEqual([])
  })

  it('says an explanation with no text could not be read', async () => {
    post.mockResolvedValue(reply({ say: '', actions: [], model: 'm' }))
    await hook().run('explain_panel')
    expect(hook().failure).toBe(UNREADABLE_ANSWER)
  })

  it('asks the answered question again as the first ask was: without the queries', async () => {
    post.mockResolvedValue(reply({ say: 'Which?', actions: [], ask: [{ field: 'namespace', question: '' }] }))
    await hook().run('write_query', 'x', {}, { fresh: true })
    await hook().answer()
    expect(post).toHaveBeenCalledTimes(2)
    for (const call of post.mock.calls) expect((call[1] as { panel: unknown }).panel).toMatchObject({ queries: [{ expr: '' }], error: '' })
  })

  it('keeps what came with a query that waits on the button, puts all of it in on the press, and one Undo takes all back', async () => {
    const pod = 'up{pod="<pod>"}'
    post.mockResolvedValue(reply({ actions: [set(pod), { id: 'set_unit', args: { unit: 'bytes' } }, { id: 'set_kind', args: { kind: 'stat' } }] }))
    await hook().run('write_query', 'x')
    expect(current.form).toMatchObject({ unit: '', kind: 'timeseries' })
    await hook().putQuery('A', pod)
    expect(current.form).toMatchObject({ unit: 'bytes', kind: 'stat' })
    expect(current.form.queries[0].expr).toBe(pod)
    hook().undo()
    expect(current.form).toMatchObject({ unit: '', kind: 'timeseries' })
    expect(current.form.queries[0].expr).toBe('rate(cpu_total[5m])')
  })
})
