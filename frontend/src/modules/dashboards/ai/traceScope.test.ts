import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const post = vi.hoisted(() => vi.fn())
const get = vi.hoisted(() => vi.fn(async () => ({ data: [{ name: 'ledger-batch' }, { name: 'quote-desk' }] })))
const tags = vi.hoisted(() => vi.fn())
const me = vi.hoisted(() => ({ grant: undefined as Record<string, string[]> | undefined }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: { permissions_matrix: { c1: ['ai.tool.dashboards_assist', 'resource.dashboard.read', 'resource.dashboard.write'] }, cluster_namespaces: me.grant } }),
  useQueryClient: () => ({ getQueryData: () => undefined, fetchQuery: (o: { queryFn: () => Promise<unknown> }) => o.queryFn() }),
}))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useAIState: () => 'on' }))
vi.mock('@/services/api', () => ({ api: { me: () => undefined } }))
vi.mock('@/services/api/client', () => ({ client: { post, get } }))
vi.mock('@/utils/uiLang', () => ({ uiLang: () => 'en' }))
vi.mock('../api', () => ({ queryApi: {}, traceApi: { tags }, QUERY_BASE: '/obs', dashboardsApi: {} }))

import type { ObsSources } from '@/utils/obsSources'
import { panelForm } from '../edit/draft'
import { attributeNamesFor } from '../explore/exploreAi'
import { completionSource } from '../explore/source'
import type { EditorDraft } from './assist'
import { queryScope, traceNamespaceAttribute, traceNamespaceLeft } from './queryScope'
import { useAssist, type AssistInput } from './useAssist'

// What a press says and sends of the namespace of a trace query.

const ATTRIBUTE = 'resource.deploy.zone_name'
const obs = (stores: string[] = ['tempo']) => ({
  write: 'on', metrics: { state: 'off' }, logs: { state: 'on', readable: true, stores: ['loki'], names: { namespace: 'ns_label' } },
  traces: { state: 'on', readable: true, stores, namespaceAttribute: 'deploy.zone_name' },
}) as unknown as ObsSources
const reader = { getQueryData: () => undefined, fetchQuery: (async () => [{ name: 'quote-desk' }]) as never }
const source = () => completionSource({ store: 'tempo', cluster: 'c1', fromMs: 0, toMs: 3_600_000, read: (_key, read) => read() })
// Jaeger's fixed list, as the server gives it for every scope
const jaeger = async () => ({ scopes: { resource: ['service.name'], intrinsic: ['duration', 'name', 'status'] }, truncated: false, fixed_list: true })

beforeEach(() => {
  fakeUnmount()
  post.mockReset()
  tags.mockReset()
  me.grant = undefined
})

describe('the namespace of a trace query', () => {
  it('is sent by the trace store\'s attribute, a log store\'s by its label', async () => {
    expect((await queryScope(reader, 'c1', obs(), 'tempo')).namespace_label).toBe(ATTRIBUTE)
    expect((await queryScope(reader, 'c1', obs(), 'loki')).namespace_label).toBe('ns_label')
    expect((await queryScope(reader, 'c1', obs(), 'tempo', 'loki')).namespace_label).toBe('ns_label')
    expect(traceNamespaceAttribute(obs(), 'tempo')).toBe(ATTRIBUTE)
    expect(traceNamespaceAttribute(obs(), 'loki')).toBeUndefined()
  })

  it.each(['jaeger', 'refused'])('stands among the names where the store\'s list is fixed or not read (%s)', async (kind) => {
    if (kind === 'jaeger') tags.mockImplementation(jaeger)
    else tags.mockRejectedValue(new Error('attribute lists are not served'))
    const got = await attributeNamesFor(source(), 'slow spans in quote-desk', ATTRIBUTE)
    expect(got.names[0]).toBe(ATTRIBUTE)
    // the model is still told how the read went: the added name is not counted as one the store gave
    expect(got.held).toBe(got.names.length - 1)
    expect(got.cut).toBe(true)
  })

  it('is not added to a list the store gave whole', async () => {
    tags.mockImplementation(async (_c: string, o: { scope: string }) => ({ scopes: { [o.scope]: ['host.name'] }, truncated: false }))
    const got = await attributeNamesFor(source(), 'slow spans', ATTRIBUTE)
    expect(got.names).not.toContain(ATTRIBUTE)
  })

  it.each([
    ['slow requests in quote-desk'], ['quote-desk에서 느린 요청'], ['ledger-batch의 오류 스팬'], ['errors of the Quote-Desk namespace'],
  ])('is told as left out where the words name one: %s', (words) => {
    expect(traceNamespaceLeft(words, ['ledger-batch', 'quote-desk'], '{ status = error }', ATTRIBUTE)).toHaveLength(1)
    expect(traceNamespaceLeft(words, ['ledger-batch', 'quote-desk'], `{ ${ATTRIBUTE} = "x" }`, ATTRIBUTE)).toEqual([])
  })

  it('is not told of a name written as a service, a path or a describing word', () => {
    const left = (words: string) => traceNamespaceLeft(words, ['quote-desk', 'api', 'default'], '{ status = error }')
    for (const words of ['the quote-desk service is slow', 'quote-desk 서비스가 느림', 'errors of app quote-desk', 'service quote-desk errors', 'quote-desk 앱의 오류', '앱 quote-desk 오류', 'spans of GET /api/orders', 'errors with the default timeout']) expect(left(words), words).toEqual([])
    for (const words of ['slow in quote-desk', 'quote-desk 느린 요청', 'errors in the default namespace', 'the quote-desk service in quote-desk', 'pods in quote-desk', 'errors of quote-desk pods', 'quote-desk 파드 오류', 'quote-desk의 앱 오류']) expect(left(words), words).toHaveLength(1)
  })

  it('is not told of the one namespace a grant is limited to', () => {
    const left = (grant: string[]) => traceNamespaceLeft('slow in quote-desk', ['quote-desk', 'ledger-batch'], '{ status = error }', ATTRIBUTE, grant)
    expect(left(['quote-desk'])).toEqual([])
    expect(left(['quote-desk', 'ledger-batch'])).toEqual(['quote-desk'])
  })

  it('is not told where the words name none', () => {
    expect(traceNamespaceLeft('느린 요청', ['quote-desk'], '{ }')).toEqual([])
    expect(traceNamespaceLeft('slow requests in quote-desk', undefined, '{ }')).toEqual([])
  })

  it('the panel editor sends the attribute, names it for a Jaeger store and says a query without it', async () => {
    tags.mockImplementation(jaeger)
    post.mockResolvedValue({ data: { say: 'set', actions: [{ id: 'set_query', args: { ref_id: 'A', expr: '{ resource.service.name = "api" }' } }], ask: [], dropped: [], tries: 1 } })
    let draft: EditorDraft = { form: panelForm({ kind: 'traces', queries: [{ refId: 'A', store: 'tempo', expr: '' }] }), place: { section: 0, x: '0', y: '0', w: '6', h: '4' }, time: { from: 'now-1h', to: 'now' } }
    const input = (): AssistInput => ({
      cluster: 'c1', scopeCluster: 'c1', dashboardId: 'd1', draft, setDraft: (d) => { draft = d }, suggested: [], error: '', empty: false,
      source: { metrics: vi.fn(), labelNames: vi.fn(), labelValues: vi.fn(), reads: () => 0 } as never, window: null, panel: { title: 'spans', unit: '' }, obs: obs(['jaeger']),
    })
    const hook = () => fakeRender(() => useAssist(input()))
    await hook().run('write_query', 'quote-desk에서 느린 요청')
    const sent = post.mock.calls.at(-1)?.[1] as { namespace_label: string; labels: string[] }
    expect(sent.namespace_label).toBe(ATTRIBUTE)
    expect(sent.labels).toContain(ATTRIBUTE)
    expect(hook().notices).toContainEqual({ key: 'traceNamespaceLeft', params: { name: 'quote-desk' } })
    // the grant arrives after the press's callback was made: it is the one read
    const { run } = hook()
    me.grant = { c1: ['quote-desk'] }
    hook()
    post.mockResolvedValue({ data: { say: 'set', actions: [{ id: 'set_query', args: { ref_id: 'A', expr: '{ status = error }' } }], ask: [], dropped: [], tries: 1 } })
    await run('write_query', 'quote-desk에서 느린 요청')
    expect(post).toHaveBeenCalledTimes(2)
    expect(draft.form.queries[0].expr).toBe('{ status = error }')
    expect(hook().notices.map((n) => n.key)).not.toContain('traceNamespaceLeft')
  })
})
