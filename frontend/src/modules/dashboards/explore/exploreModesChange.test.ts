import { beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('@/testing/fakeHooks')).fakeHooks,
  useImperativeHandle: (ref: { current: unknown } | null, make: () => unknown) => { if (ref) ref.current = make() },
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }))
const post = vi.hoisted(() => vi.fn())
const get = vi.hoisted(() => vi.fn(async () => ({ data: [{ name: 'shop-api' }, { name: 'default' }] })))
vi.mock('@/services/api/client', () => ({ client: { post, get } }))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ getQueryData: () => undefined, fetchQuery: (o: { queryFn: () => unknown }) => o.queryFn() }) }))
vi.mock('@/utils/uiLang', () => ({ uiLang: () => 'en' }))
vi.mock('../ai/useAnswerId', () => ({ useAnswerId: () => 'a1' }))

import SuggestInput from '@/components/SuggestInput'
import LogBuilderPanel from './builders/LogBuilderPanel'
import ExploreAssist, { ExploreQuestions, type ExploreAssistHandle } from './ExploreAssist'
import { NotPut } from '../ai/NotPut'
import type { ObsSources } from '@/utils/obsSources'
import type { CompletionSource } from './source'

// What a change in the builder and a press on an example question do: the builder writes its query through onChange at
// each change, and a question asks the AI to write that query on the same screen (the request of "Write the query").

const source = { scope: undefined, suggest: async () => ({ items: [] }) } as unknown as CompletionSource
const obs = { metrics: { state: 'on' }, logs: { state: 'on', readable: true, stores: ['loki'], names: { namespace: 'k8s_namespace_name' } }, traces: { state: 'off', readable: true } } as unknown as ObsSources
const label = (t: string) => `dashboards.explore.tools.${t}`
const input = (tree: unknown, name: string) => elementsOf(tree, (p, type) => type === SuggestInput && p['aria-label'] === label(name))[0]

beforeEach(() => {
  fakeUnmount()
  post.mockReset()
})

describe('the log builder writes the query as it is filled', () => {
  const draw = (onChange: (q: string) => void) => () => fakeRender(() => LogBuilderPanel({ store: 'loki', source, value: '', onChange, onRun: () => {}, attempted: 0 }))

  it('gives onChange the query once a label and a value are in, and nothing while one is missing', () => {
    const onChange = vi.fn()
    const again = draw(onChange)
    again()
    ;(input(again(), 'label').props.onChange as (v: string) => void)('namespace')
    expect(onChange).toHaveBeenLastCalledWith('')
    ;(input(again(), 'value').props.onChange as (v: string) => void)('default')
    expect(onChange).toHaveBeenLastCalledWith('{namespace="default"}')
  })
})

describe('an example question', () => {
  it('hands its text to onPick', () => {
    const onPick = vi.fn()
    const tree = fakeRender(() => ExploreQuestions({ store: 'prometheus', onPick, names: { names: ['container_cpu_usage_seconds_total'], complete: true } }))
    const chip = elementsOf(tree, (p) => p['data-testid'] === 'explore-ai-q-a')[0]
    ;(chip.props.onClick as () => void)()
    expect(onPick).toHaveBeenCalledWith('dashboards.explore.ai.q.metrics.a')
  })

  it('hides a metrics question only when the whole name list lacks what it needs; unread or cut names leave it shown', () => {
    const ids = (store: 'prometheus' | 'loki', names: { names: string[]; complete: boolean } | null) => {
      const tree = fakeRender(() => ExploreQuestions({ store, onPick: vi.fn(), names }))
      return ['a', 'b'].filter((k) => elementsOf(tree, (p) => p['data-testid'] === `explore-ai-q-${k}`).length === 1)
    }
    expect(ids('prometheus', null)).toEqual(['a', 'b'])
    expect(ids('prometheus', { names: ['up'], complete: false })).toEqual(['a', 'b'])
    expect(ids('prometheus', { names: ['up'], complete: true })).toEqual([])
    expect(ids('prometheus', { names: ['kube_pod_container_status_restarts_total'], complete: true })).toEqual(['b'])
    expect(ids('prometheus', { names: ['kube_pod_container_status_restarts_total', 'container_cpu_usage_seconds_total'], complete: true })).toEqual(['a', 'b'])
    expect(ids('loki', null)).toEqual(['a', 'b'])
  })

  const ask = async (expr: string, onDraft: (q: string) => void) => {
    post.mockReset()
    post.mockResolvedValue({ data: { say: 'A query for it.', actions: [{ id: 'set_query', args: { ref_id: 'A', expr } }], ask: [], dropped: [], tries: 1 } })
    const ref: { current: ExploreAssistHandle | null } = { current: null }
    const logs = { ...source, attributeNames: async () => ['app', 'k8s_namespace_name'] } as CompletionSource
    const draw = () => fakeRender(() => ExploreAssist({
      aiOn: true, mayWrite: true, cluster: 'kind-a', store: 'loki', kind: 'logs', draft: '', onDraft, error: '', range: { from: 'now-1h', to: 'now' }, source: logs, obs, ref,
    }))
    draw()
    ref.current?.write('pods of the alpha namespace')
    await vi.waitFor(() => expect(elementsOf(draw(), (p) => p['data-testid'] === 'explore-ai-status')).toHaveLength(1))
    await vi.waitFor(() => expect(elementsOf(draw(), (p) => p.disabled === true && p['data-testid'] === 'explore-ai-write')).toHaveLength(0))
  }

  it('asks the AI once to write the query, with the question as the text and the store\'s label names, and puts the answer in the box', async () => {
    const onDraft = vi.fn()
    await ask('{k8s_namespace_name="alpha"}', onDraft)
    expect(post).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0][1]).toMatchObject({ task: 'write_query', text: 'pods of the alpha namespace', metrics: [], labels: ['k8s_namespace_name', 'app'] })
    expect(onDraft).toHaveBeenCalledWith('{k8s_namespace_name="alpha"}')
  })

  it('sends the namespaces the person can see, the configured label and the other stores', async () => {
    await ask('{k8s_namespace_name="shop-api"}', vi.fn())
    expect(post.mock.calls[0][1]).toMatchObject({ namespaces: ['shop-api', 'default'], namespaces_truncated: false, namespace_label: 'k8s_namespace_name', other_stores: ['metrics'] })
  })

  it('leaves the list out when it cannot be read', async () => {
    get.mockRejectedValueOnce(new Error('403'))
    await ask('{k8s_namespace_name="shop"}', vi.fn())
    expect(post.mock.calls[0][1]).not.toHaveProperty('namespaces')
  })

  it('puts a query held back for its namespace in the box only when the person picks one', async () => {
    post.mockReset()
    const namespace = { ref_id: 'A', names: ['shop'], expr: '{k8s_namespace_name="shop"}', choices: [{ name: 'shop-api', expr: '{k8s_namespace_name="shop-api"}' }] }
    post.mockResolvedValue({ data: { say: 'Done.', actions: [], ask: [], dropped: [], tries: 1, namespace_held: [namespace] } })
    const onDraft = vi.fn()
    const ref: { current: ExploreAssistHandle | null } = { current: null }
    const draw = () => fakeRender(() => ExploreAssist({
      aiOn: true, mayWrite: true, cluster: 'kind-a', store: 'loki', kind: 'logs', draft: '', onDraft, error: '', range: { from: 'now-1h', to: 'now' }, source, obs, ref,
    }))
    draw()
    ref.current?.write('pods of the shop namespace')
    await vi.waitFor(() => expect(elementsOf(draw(), (_, type) => type === NotPut)).toHaveLength(1))
    expect(onDraft).not.toHaveBeenCalled()
    expect(elementsOf(draw(), (p) => p['data-testid'] === 'explore-ai-say')).toHaveLength(0)
    const shown = elementsOf(draw(), (_, type) => type === NotPut)[0]
    ;(shown.props.onQuery as (ref: string, q: string) => void)('A', namespace.choices[0].expr)
    expect(onDraft).toHaveBeenCalledWith('{k8s_namespace_name="shop-api"}')
  })

  // one press in the metrics store, its answer held until `finish`
  const press = () => {
    post.mockReset()
    let finish: (data: unknown) => void = () => {}
    post.mockImplementationOnce(() => new Promise((resolve) => { finish = (data) => resolve({ data }) }))
    const onDraft = vi.fn()
    const onStore = vi.fn()
    const at = { store: 'prometheus' as 'prometheus' | 'loki', cluster: 'kind-a', draft: 'up' }
    const ref: { current: ExploreAssistHandle | null } = { current: null }
    const draw = () => fakeRender(() => ExploreAssist({
      aiOn: true, mayWrite: true, cluster: at.cluster, store: at.store, kind: 'timeseries', draft: at.draft, onDraft, onStore, error: '', range: { from: 'now-1h', to: 'now' }, source, obs, ref,
    }))
    draw()
    ref.current?.write('error lines of shop-api')
    const answered = async (data: object) => {
      await vi.waitFor(() => expect(post.mock.calls.length).toBeGreaterThan(0))
      finish({ say: '', actions: [], ask: [], dropped: [], tries: 0, ...data })
      await vi.waitFor(() => expect(elementsOf(draw(), (p) => p.disabled === true && p['data-testid'] === 'explore-ai-write')).toHaveLength(0))
    }
    const notPut = () => elementsOf(draw(), (_, type) => type === NotPut)
    return { at, draw, answered, notPut, onDraft, onStore }
  }

  it('drops an answer that comes after the store was changed, and asks nothing on a later change of cluster', async () => {
    const p = press()
    await vi.waitFor(() => expect(post.mock.calls.length).toBe(1))
    p.at.store = 'loki'
    p.draw()
    await p.answered({ store: 'logs' })
    expect(p.notPut()).toHaveLength(0)
    p.at.cluster = 'kind-b'
    p.draw()
    await new Promise((r) => setTimeout(r, 20))
    expect(post).toHaveBeenCalledTimes(1)
    expect(p.onDraft).not.toHaveBeenCalled()
  })

  it('puts the query that was in the box back on Undo after asking again in the other store', async () => {
    const p = press()
    await p.answered({ store: 'logs' })
    ;(p.notPut()[0].props.onStore as (s: string) => void)('logs')
    expect(p.onStore).toHaveBeenCalledWith('loki')
    post.mockResolvedValueOnce({ data: { say: 'ok', actions: [{ id: 'set_query', args: { ref_id: 'A', expr: '{app="a"}' } }], ask: [], dropped: [], tries: 1 } })
    p.at.store = 'loki'
    p.draw()
    await vi.waitFor(() => expect(p.onDraft).toHaveBeenCalledWith('{app="a"}'))
    await vi.waitFor(() => expect(elementsOf(p.draw(), (x) => x['data-testid'] === 'explore-ai-undo')).toHaveLength(1))
    ;(elementsOf(p.draw(), (x) => x['data-testid'] === 'explore-ai-undo')[0].props.onClick as () => void)()
    expect(p.onDraft).toHaveBeenLastCalledWith('up')
  })

  it('puts a query in and still points to the other store when the answer has both', async () => {
    const p = press()
    await p.answered({ store: 'logs', actions: [{ id: 'set_query', args: { ref_id: 'A', expr: 'sum(up)' } }] })
    expect(p.onDraft).toHaveBeenCalledWith('sum(up)')
    expect(p.notPut()).toHaveLength(1)
  })

  it('leaves the box of a log store alone when the answer is a query of another language', async () => {
    const onDraft = vi.fn()
    await ask('sum(up)', onDraft)
    expect(onDraft).not.toHaveBeenCalled()
  })

  it('puts the query in with the kept name, swaps it on a press, and Undo still goes back to what was typed', async () => {
    const p = press()
    const kept = { ref_id: 'A', names: ['shop'], named: ['shop-api'], unseen: false, choices: [{ name: 'shop-api', expr: 'up{namespace="shop-api"}' }] }
    await p.answered({ actions: [{ id: 'set_query', args: { ref_id: 'A', expr: 'up{namespace="shop"}' } }], namespace_kept: [kept] })
    expect(p.onDraft).toHaveBeenLastCalledWith('up{namespace="shop"}')
    ;(p.notPut()[0].props.onQuery as (ref: string, q: string) => void)('A', kept.choices[0].expr)
    expect(p.onDraft).toHaveBeenLastCalledWith('up{namespace="shop-api"}')
    ;(elementsOf(p.draw(), (x) => x['data-testid'] === 'explore-ai-undo')[0].props.onClick as () => void)()
    expect(p.onDraft).toHaveBeenLastCalledWith('up')
  })
  const offered = async (over: { empty: boolean; draft: string }) => {
    const elsewhere = { ref_id: 'A', name: 'reef', label: 'app', was: 'up{app="reef"}', expr: 'up{namespace="reef"}' }
    post.mockReset()
    post.mockResolvedValue({ data: { say: 'Done.', actions: [{ id: 'set_query', args: { ref_id: 'A', expr: elsewhere.was } }], ask: [], dropped: [], tries: 1, namespace_elsewhere: [elsewhere] } })
    const ref: { current: ExploreAssistHandle | null } = { current: null }
    const at = { draft: '', empty: false }
    const draw = () => fakeRender(() => ExploreAssist({
      aiOn: true, mayWrite: true, cluster: 'kind-a', store: 'prometheus', kind: 'timeseries', draft: at.draft, onDraft: (q: string) => { at.draft = q }, error: '',
      empty: at.empty, range: { from: 'now-1h', to: 'now' }, source, obs, ref,
    }))
    draw()
    ref.current?.write('errors of reef')
    await vi.waitFor(() => expect(at.draft).toBe(elsewhere.was))
    Object.assign(at, over)
    const box = elementsOf(draw(), (_, type) => type === NotPut)[0]
    return { elsewhere, shown: (box?.props.held as { elsewhere?: unknown[] } | undefined)?.elsewhere }
  }

  it('offers the namespace label while the query it wrote returns nothing', async () => {
    const { elsewhere, shown } = await offered({ empty: true, draft: 'up{app="reef"}' })
    expect(shown).toEqual([elsewhere])
  })

  it('offers no namespace label over a query with results, or one edited since', async () => {
    expect((await offered({ empty: false, draft: 'up{app="reef"}' })).shown).toBeUndefined()
    fakeUnmount()
    expect((await offered({ empty: true, draft: 'up{app="reef"} > 0' })).shown).toBeUndefined()
  })

  it('names a value the store does not have on a fix of an empty result, and drops it once the box is edited', async () => {
    post.mockReset()
    post.mockResolvedValue({ data: { say: 'No such pod.', actions: [], ask: [], dropped: [], tries: 1 } })
    const values = { suggest: async (c: { prefix: string }) => ({ items: ['kelp-0'].filter((v) => v.includes(c.prefix)).map((v) => ({ label: v })) }) } as unknown as CompletionSource
    const at = { draft: 'up{pod="kelp"}' }
    const ref: { current: ExploreAssistHandle | null } = { current: null }
    const draw = () => fakeRender(() => ExploreAssist({
      aiOn: true, mayWrite: true, cluster: 'kind-a', store: 'prometheus', kind: 'timeseries', draft: at.draft, onDraft: () => {}, error: '', empty: true,
      range: { from: 'now-1h', to: 'now' }, source: values, obs, ref,
    }))
    draw()
    ;(elementsOf(draw(), (p) => p['data-testid'] === 'explore-ai-fix')[0].props.onClick as () => void)()
    const shown = () => (elementsOf(draw(), (_, type) => type === NotPut)[0]?.props.held as { values?: { value: string }[] } | undefined)?.values ?? []
    await vi.waitFor(() => expect(shown().map((v) => v.value)).toEqual(['kelp']))
    expect(elementsOf(draw(), (p) => p['data-testid'] === 'explore-ai-say')).toHaveLength(1)
    at.draft = 'up'
    expect(shown()).toEqual([])
  })

  it('takes the kept line and its swap away once the query it put in was edited, and Undo still works', async () => {
    const p = press()
    const kept = { ref_id: 'A', names: ['shop'], named: ['shop-api'], unseen: false, choices: [{ name: 'shop-api', expr: 'up{namespace="shop-api"}' }] }
    await p.answered({ actions: [{ id: 'set_query', args: { ref_id: 'A', expr: 'up{namespace="shop"}' } }], namespace_kept: [kept] })
    const swaps = () => elementsOf(NotPut(p.notPut()[0].props as unknown as Parameters<typeof NotPut>[0]), (x) => x['data-testid'] === 'ai-namespace-swap')
    p.at.draft = 'up{namespace="shop"}'
    expect(swaps()).toHaveLength(1)
    p.at.draft = 'topk(5, up{namespace="shop"})'
    expect(swaps()).toHaveLength(0)
    ;(elementsOf(p.draw(), (x) => x['data-testid'] === 'explore-ai-undo')[0].props.onClick as () => void)()
    expect(p.onDraft).toHaveBeenLastCalledWith('up')
  })
})
