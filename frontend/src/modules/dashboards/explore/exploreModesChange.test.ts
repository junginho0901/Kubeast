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
    post.mockResolvedValue({ data: { say: 'Done.', actions: [], ask: [], dropped: [], tries: 1, namespace } })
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
    ;(shown.props.onQuery as (q: string) => void)(namespace.choices[0].expr)
    expect(onDraft).toHaveBeenCalledWith('{k8s_namespace_name="shop-api"}')
  })

  it('leaves the box of a log store alone when the answer is a query of another language', async () => {
    const onDraft = vi.fn()
    await ask('sum(up)', onDraft)
    expect(onDraft).not.toHaveBeenCalled()
  })
})
