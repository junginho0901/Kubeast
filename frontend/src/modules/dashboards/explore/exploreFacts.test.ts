import { beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  ...(await import('@/testing/fakeHooks')).fakeHooks,
  useImperativeHandle: (ref: { current: unknown } | null, make: () => unknown) => { if (ref) ref.current = make() },
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k} ${Object.values(o).filter((v) => typeof v !== 'object').join(' ')}` : k) }) }))
const post = vi.hoisted(() => vi.fn())
const get = vi.hoisted(() => vi.fn(async () => ({ data: [{ name: 'shop-api' }, { name: 'web' }] })))
vi.mock('@/services/api/client', () => ({ client: { post, get } }))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ getQueryData: () => undefined, fetchQuery: (o: { queryFn: () => unknown }) => o.queryFn() }) }))
vi.mock('@/utils/uiLang', () => ({ uiLang: () => 'en' }))
vi.mock('../ai/useAnswerId', () => ({ useAnswerId: () => 'a1' }))

import ExploreAssist, { type ExploreAssistHandle } from './ExploreAssist'
import { AskChoices } from '../ai/AskChoices'
import { Notices } from '../ai/Notices'
import { NotPut } from '../ai/NotPut'
import { AnswerCard } from '../ai/answer/AnswerCard'
import { unfilledOf } from './exploreAi'
import type { ObsSources } from '@/utils/obsSources'
import type { CompletionSource } from './source'
import type { QueryStore } from './completion'

// What Explore's AI line says and sends of what the screen knows: the model's questions as choices, what was not put in
// and why, a list that was not read, an empty result, and the count per question.

const obs = { write: 'on', metrics: { state: 'on', shared: false }, logs: { state: 'on', readable: true, stores: ['loki'], names: { namespace: 'ns' } }, traces: { state: 'off', readable: true } } as unknown as ObsSources
const reading = (failed?: string, more: Partial<Record<keyof CompletionSource, unknown>> = {}) => ({ metricNames: async () => ({ names: ['up'], truncated: false, failed }), attributeNames: async () => ['app'], ...more }) as unknown as CompletionSource

const set = (expr: string) => ({ id: 'set_query', args: { ref_id: 'A', expr } })
const reply = (over: Record<string, unknown> = {}) => ({ data: { say: 'I set it.', actions: [set('up')], ask: [], dropped: [], tries: 1, ...over } })

interface Props {
  onStore?: (next: QueryStore) => void; draft: string; store: QueryStore; error: string; empty: boolean; source: CompletionSource; onRange?: (from: string, to?: string) => void; timeZone?: string; namespace?: string; clusters?: string[]; drawn?: { series: number } }
function screen(over: Partial<Props> = {}) {
  const props: Props = { draft: '', store: 'prometheus', error: '', empty: false, source: reading(), ...over }
  const onDraft = vi.fn((q: string) => { props.draft = q })
  const ref: { current: ExploreAssistHandle | null } = { current: null }
  const draw = () => fakeRender(() => ExploreAssist({ aiOn: true, mayWrite: true, cluster: 'c1', kind: 'timeseries', range: { from: 'now-1h', to: 'now' }, obs, onDraft, ref, ...props }))
  const find = (id: string) => elementsOf(draw(), (p) => p['data-testid'] === id)
  const part = (type: unknown) => elementsOf(draw(), (_, t) => t === type)[0]?.props as Record<string, never> | undefined
  const press = async (asked: string) => {
    draw()
    const before = post.mock.calls.length
    ref.current?.write(asked)
    await vi.waitFor(() => expect(elementsOf(draw(), (p) => p.disabled === true && p['data-testid'] === 'explore-ai-write')).toHaveLength(0))
    return post.mock.calls.length > before
  }
  const texts = (id: string) => find(id).map((e) => String((e.props as { children: unknown }).children))
  return { props, onDraft, draw, find, part, press, texts }
}
const body = (n = -1) => post.mock.calls.at(n)?.[1] as { answers: unknown; tries: number; panel: { empty: boolean } }

beforeEach(() => {
  fakeUnmount()
  post.mockReset()
  post.mockResolvedValue(reply())
})

describe('what Explore\'s AI line says and sends', () => {
  it('sends the label names of the metrics a Prometheus query will read, from one read', async () => {
    const seriesLabels = vi.fn(async () => ({ names: ['__name__', 'kubernetes_namespace', 'kubernetes_pod_name'], truncated: false }))
    const metricNames = async () => ({ names: ['app_restarts_total'], truncated: false })
    const s = screen({ source: reading(undefined, { metricNames, seriesLabels }) })
    await s.press('restarts of each pod')
    expect(seriesLabels).toHaveBeenCalledTimes(1)
    expect(seriesLabels).toHaveBeenCalledWith('app_restarts_total')
    expect(post.mock.calls.at(-1)?.[1]).toMatchObject({ labels: ['kubernetes_pod_name', 'kubernetes_namespace'] })
  })

  it('reads every label name when the model asks for more of a list of some metrics', async () => {
    const seriesLabels = vi.fn(async (m: unknown) => ({ names: m ? ['pod'] : ['pod', 'uri'], truncated: false }))
    const metricNames = async () => ({ names: ['app_restarts_total', 'node_load1'], truncated: false })
    post.mockResolvedValue(reply({ actions: [], look_for: [{ list: 'labels', word: 'uri' }] }))
    const s = screen({ source: reading(undefined, { metricNames, seriesLabels }) })
    await s.press('restarts of each pod')
    expect(seriesLabels.mock.calls).toEqual([['app_restarts_total'], ['']])
    const told = s.part(Notices) as unknown as { items: { id: string; args?: { names?: string[] } }[] }
    expect(told.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'names_found', args: { names: ['uri'] } })]))
  })

  it('calls the labels a part where the list of metric names was itself cut', async () => {
    const seriesLabels = vi.fn(async () => ({ names: ['pod'], truncated: false }))
    const metricNames = async () => ({ names: ['app_restarts_total'], truncated: true })
    const s = screen({ source: reading(undefined, { metricNames, seriesLabels }) })
    await s.press('restarts')
    expect(post.mock.calls.at(-1)?.[1]).toMatchObject({ facts: { lists: expect.arrayContaining([expect.objectContaining({ of: 'labels', cut: true })]) } })
  })

  it('tells the model the label names of a Prometheus store were not received, not that there are none', async () => {
    const seriesLabels = vi.fn(async () => ({ names: [], failed: '502' }))
    const s = screen({ source: reading(undefined, { seriesLabels }) })
    await s.press('restarts')
    expect(post.mock.calls.at(-1)?.[1]).toMatchObject({ labels: [], facts: { lists: expect.arrayContaining([expect.objectContaining({ of: 'labels', state: 'failed' })]) } })
    expect(s.texts('explore-ai-notice')).toContain('dashboards.ai.namesUnread 502')
  })

  it('E58: says the metric names could not be read', async () => {
    const s = screen({ source: reading('500') })
    await s.press('restarts of shop')
    expect(s.texts('explore-ai-notice')).toEqual(['dashboards.ai.namesUnread 500'])
  })

  it('says why the log label names were refused, tells the model they were not received and leaves the box', async () => {
    const attributeNames = async () => { throw Object.assign(new Error('403'), { response: { data: { detail: 'pods/log is forbidden for this user' } } }) }
    post.mockResolvedValue(reply({ say: 'I could not read it.', actions: [] }))
    const s = screen({ store: 'loki', draft: '{app="mine"}', source: reading(undefined, { attributeNames }) })
    await s.press('lines with a timeout')
    expect(s.texts('explore-ai-notice')).toContain('dashboards.ai.namesUnread pods/log is forbidden for this user')
    expect(post.mock.calls.at(-1)?.[1]).toMatchObject({ labels: [], facts: { lists: [expect.objectContaining({ of: 'labels', state: 'failed' })] } })
    expect(s.onDraft).not.toHaveBeenCalled()
  })

  it('E59: draws the model\'s questions as choices and sends the chosen values; a range goes to the time box', async () => {
    const onRange = vi.fn()
    post.mockResolvedValue(reply({ say: 'Which one?', actions: [], ask: [{ field: 'namespace', question: '' }, { field: 'metric', question: '' }, { field: 'range', question: '' }] }))
    const s = screen({ onRange })
    await s.press('pod memory')
    type Choices = { asks: unknown[]; onChoose: (f: string, v: string) => void; onSubmit: () => void; load: (f: string, typed: string) => Promise<{ items: string[] }> }
    const choices = () => s.part(AskChoices) as unknown as Choices
    expect(choices().asks).toHaveLength(3)
    expect((await choices().load('namespace', '')).items).toEqual(['shop-api', 'web'])
    choices().onChoose('namespace', 'web')
    choices().onChoose('metric', 'up')
    choices().onChoose('range', 'now-6h')
    expect(onRange).toHaveBeenCalledWith('now-6h')
    choices().onSubmit()
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    expect(body().answers).toEqual({ namespace: 'web', metric: 'up', range: 'now-6h' })
  })

  it.each([
    ['E60: a query of a shape the server dropped', { actions: [], dropped: [{ id: 'set_query', reason: 'bad_args' }] }, 'dashboards.ai.dropped 1'],
    ['E61: a query with a masked value', { actions: [set('up{namespace="<REDACTED:token>"}')] }, 'dashboards.ai.unfilled <REDACTED:token>'],
    ['a unit alone, dropped', { actions: [], dropped: [{ id: 'set_time_range', reason: 'not_offered' }] }, 'dashboards.ai.dropped 1'],
  ])('%s: the box stays, it is said, and the model\'s sentence is not shown', async (_, over, notice) => {
    post.mockResolvedValue(reply(over))
    const s = screen({ draft: 'old' })
    await s.press('x')
    expect(s.onDraft).not.toHaveBeenCalled()
    expect(s.texts('explore-ai-notice')).toContain(notice)
    expect(s.find('explore-ai-say')).toHaveLength(0)
  })

  it('takes only what is left to fill in, not a pattern, a line filter or a value the person wrote', () => {
    const of = (expr: string, known = '') => unfilledOf(reply({ actions: [set(expr)] }).data as never, known)
    expect(of('{app=<app>} |= "x"')).toEqual(['<app>'])
    expect(of('up{pod=~"<REDACTED:token>"}')).toEqual(['<REDACTED:token>'])
    for (const fine of ['{app="a"} | pattern "<ip> - <_>"', '{app="a"} |= "<html>"', '{app="a"} != "<nil>"', 'a < b', 'x > bool 1']) expect(of(fine)).toEqual([])
    expect(of('{u="<nil>"}', 'lines where u is <nil>')).toEqual([])
  })

  it('E62, E63: a fourth question and another store are asked; the same question a fourth time is not', async () => {
    const s = screen()
    for (let i = 0; i < 3; i++) expect(await s.press('same')).toBe(true)
    expect(await s.press('same')).toBe(false)
    expect(await s.press('another')).toBe(true)
    expect(body().tries).toBe(0)
    s.props.store = 'loki'
    expect(await s.press('same')).toBe(true)
  })

  it('E64: an answer that was not put in is not counted, and the person\'s own text starts the count again', async () => {
    post.mockResolvedValue(reply({ actions: [set('{app="a"} |= "x"')] }))
    const s = screen()
    for (let i = 0; i < 4; i++) expect(await s.press('same')).toBe(true)
    expect(body().tries).toBe(0)
    post.mockResolvedValue(reply())
    for (let i = 0; i < 3; i++) await s.press('same')
    expect(await s.press('same')).toBe(false)
    s.props.draft = 'typed by hand'
    s.draw()
    expect(await s.press('same')).toBe(true)
  })

  it('says nothing was changed under a sentence that only says what it will do, or none', async () => {
    for (const say of ['I will write the query.', '']) {
      post.mockResolvedValue(reply({ say, actions: [] }))
      const s = screen()
      await s.press('restarts')
      expect((s.part(Notices) as unknown as { items: { id: string }[] }).items).toEqual([{ id: 'nothing_done' }])
    }
  })

  it('E65: an empty result is sent as empty and has the fix button', async () => {
    const s = screen({ draft: 'up', empty: true })
    s.draw()
    const fix = s.find('explore-ai-fix')
    expect(fix).toHaveLength(1)
    ;(fix[0].props as { onClick: () => void }).onClick()
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(body().panel.empty).toBe(true)
  })

  it('shows what the server saw, and that an answer was cut', async () => {
    post.mockResolvedValue(reply({ cut: true, notices: [{ id: 'no_metrics_query', args: { kind: 'jaeger' } }] }))
    const s = screen()
    await s.press('x')
    expect((s.part(Notices) as unknown as { items: { id: string }[] }).items.map((n) => n.id)).toEqual(['cut', 'no_metrics_query'])
  })

  it('asks an older server again without the fields it refuses', async () => {
    post.mockRejectedValueOnce(Object.assign(new Error('422'), { response: { status: 422 } }))
    const s = screen()
    await s.press('x')
    expect(post).toHaveBeenCalledTimes(2)
    expect(body()).not.toHaveProperty('namespaces')
    expect(s.onDraft).toHaveBeenCalledWith('up')
  })

  const NONE = 'sum(kube_replicaset_owner{owner_kind="<none>"})'
  type Box = { held: { fill?: { expr: string }[] }; onQuery: (ref: string, q: string) => void }
  const box = (s: ReturnType<typeof screen>) => s.part(NotPut) as unknown as Box | undefined
  const press1 = (s: ReturnType<typeof screen>, id: string) => (s.find(id)[0].props as { onClick: () => void }).onClick()

  it('holds a query with a name in angle brackets for the person: put in by their press, counted then, undone to what was there', async () => {
    post.mockResolvedValue(reply({ actions: [set(NONE)] }))
    const s = screen({ draft: 'old' })
    for (let i = 0; i < 4; i++) expect(await s.press('same')).toBe(true)
    expect(body().tries).toBe(0)
    expect(s.onDraft).not.toHaveBeenCalled()
    expect(s.find('explore-ai-say')).toHaveLength(0)
    expect(box(s)!.held.fill).toEqual([{ ref_id: 'A', names: ['<none>'], expr: NONE }])
    box(s)!.onQuery('A', NONE)
    expect(s.props.draft).toBe(NONE)
    expect(box(s)).toBeUndefined()
    press1(s, 'explore-ai-undo')
    expect(s.props.draft).toBe('old')
    await s.press('same')
    expect(body().tries).toBe(1)
  })

  it('offers no button for a masked value, and takes a name of any script or with spaces as something to fill in', async () => {
    post.mockResolvedValue(reply({ actions: [set('up{pod="<REDACTED:token>"}')] }))
    const s = screen()
    await s.press('x')
    expect(box(s)).toBeUndefined()
    for (const expr of ['up{namespace="<네임스페이스>"}', 'up{namespace="<your namespace>"}', 'up{namespace=~"<namespace>.*"}']) {
      expect(unfilledOf(reply({ actions: [set(expr)] }).data as never, '')).toHaveLength(1)
    }
  })

  it('does not write over what the person typed while the answer was awaited: the query waits for their press', async () => {
    let done: (v: unknown) => void = () => undefined
    post.mockReturnValue(new Promise((r) => { done = r }))
    const s = screen({ draft: 'q0' })
    s.draw()
    ;(s.props as { draft: string }).draft = 'q0'
    const running = s.press('x')
    await vi.waitFor(() => expect(post).toHaveBeenCalled())
    s.props.draft = 'typed meanwhile'
    s.draw()
    done(reply())
    await running
    expect(s.props.draft).toBe('typed meanwhile')
    expect(s.onDraft).not.toHaveBeenCalled()
    press1(s, 'explore-ai-put')
    expect(s.props.draft).toBe('up')
    press1(s, 'explore-ai-undo')
    expect(s.props.draft).toBe('typed meanwhile')
  })

  it('keeps what the person typed after the answer was put in: one Undo goes back, the next brings it back', async () => {
    const s = screen({ draft: 'q0' })
    await s.press('x')
    s.props.draft = 'edited'
    s.draw()
    press1(s, 'explore-ai-undo')
    expect(s.props.draft).toBe('q0')
    press1(s, 'explore-ai-undo')
    expect(s.props.draft).toBe('edited')
    expect(s.find('explore-ai-undo')).toHaveLength(0)
  })

  it('asks the answered question again without the box\'s query, as the first ask in the other store was', async () => {
    const s = screen({ draft: 'rate(x[5m])', error: 'parse error' })
    post.mockResolvedValue(reply({ actions: [], store: 'logs' }))
    const onStore = vi.fn((next: QueryStore) => { s.props.store = next })
    ;(s.props as { onStore?: unknown }).onStore = onStore
    s.draw()
    ;(s.find('explore-ai-text')[0].props as { onChange: (e: unknown) => void }).onChange({ target: { value: 'errors' } })
    s.draw()
    await s.press('errors')
    post.mockResolvedValue(reply({ say: 'Which?', actions: [], ask: [{ field: 'namespace', question: '' }] }))
    ;(box(s) as unknown as { onStore: (x: string) => void }).onStore('logs')
    await vi.waitFor(() => { s.draw(); expect(post).toHaveBeenCalledTimes(2) })
    await vi.waitFor(() => expect(s.part(AskChoices)).toMatchObject({ busy: false }))
    ;(s.part(AskChoices) as unknown as { onSubmit: () => void }).onSubmit()
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(3))
    for (const n of [1, 2]) expect((post.mock.calls[n][1] as { panel: unknown }).panel).toMatchObject({ queries: [{ expr: '' }], error: '' })
  })

  it('says the list was not read, not that it was cut, and says a cut list once', async () => {
    get.mockRejectedValue(new Error('403'))
    post.mockResolvedValue(reply({ namespace_unchecked: ['gone'] }))
    const s = screen()
    await s.press('x')
    expect(s.texts('explore-ai-notice')).toEqual(['dashboards.ai.namespaceUnread'])
    get.mockResolvedValue({ data: [] })
    const many = { suggest: async () => ({ items: [{ kind: 'metric', label: 'up', insert: 'up' }], truncated: true }) } as unknown as CompletionSource
    post.mockResolvedValue(reply({ actions: [], notices: [{ id: 'list_cut' }] }))
    s.props.source = many
    await s.press('y')
    expect((s.part(Notices) as unknown as { items: { id: string }[] }).items.filter((n) => n.id === 'list_cut')).toHaveLength(1)
  })

  it('does not count a query held for its namespace until the person chooses it', async () => {
    post.mockResolvedValue(reply({ actions: [], namespace_held: [{ ref_id: 'A', names: ['gone'], expr: 'up{namespace="gone"}', choices: [] }] }))
    const s = screen()
    for (let i = 0; i < 4; i++) expect(await s.press('same')).toBe(true)
    expect(body().tries).toBe(0)
    box(s)!.onQuery('A', 'up{namespace="gone"}')
    post.mockResolvedValue(reply())
    await s.press('same')
    expect(body().tries).toBe(1)
  })

  it('goes back to what was typed after two answers in a row', async () => {
    const s = screen({ draft: 'q0' })
    await s.press('x')
    post.mockResolvedValue(reply({ actions: [set('up{job="a"}')] }))
    s.draw()
    await s.press('y')
    press1(s, 'explore-ai-undo')
    expect(s.props.draft).toBe('q0')
  })

  it('looks at a chosen namespace query as at any answer: a name to fill in waits, a masked value is not put in', async () => {
    const held = (expr: string) => reply({ actions: [], namespace_held: [{ ref_id: 'A', names: ['gone'], expr, choices: [] }] })
    post.mockResolvedValue(held('up{pod="<pod>"}'))
    const s = screen({ draft: 'old' })
    await s.press('x')
    box(s)!.onQuery('A', 'up{pod="<pod>"}')
    expect(s.props.draft).toBe('old')
    expect(box(s)!.held.fill).toEqual([{ ref_id: 'A', names: ['<pod>'], expr: 'up{pod="<pod>"}' }])
    box(s)!.onQuery('A', 'up{pod="<pod>"}')
    expect(s.props.draft).toBe('up{pod="<pod>"}')
    post.mockResolvedValue(held('up{pod="<REDACTED:token>"}'))
    await s.press('y')
    box(s)!.onQuery('A', 'up{pod="<REDACTED:token>"}')
    expect(s.props.draft).toBe('up{pod="<pod>"}')
    expect(s.texts('explore-ai-notice')).toContain('dashboards.ai.unfilled <REDACTED:token>')
  })
})

describe('what a press sends of the screen, and what is done with what comes back', () => {
  type Sent = { actions: string[]; metrics?: string[]; facts?: Record<string, unknown> & { lists?: Record<string, unknown>[] } }
  const sent = (n = -1) => post.mock.calls.at(n)?.[1] as Sent
  const told = (s: ReturnType<typeof screen>) => (s.part(Notices) as unknown as { items: { id: string; args?: Record<string, unknown>; action?: { id: string; run: () => void } }[] }).items

  it('sends the zone, the picked namespace, the store kinds, the state of the name list and what was drawn', async () => {
    const s = screen({ timeZone: 'Asia/Seoul', namespace: 'shop', clusters: ['c1', 'Blue'], drawn: { series: 3 } })
    await s.press('requests')
    expect(sent().facts).toMatchObject({
      time_zone: 'Asia/Seoul', namespace: 'shop', drawn: { series: 3 },
      lists: [{ of: 'metrics', ref: 'A', state: 'ok', looked_for: ['request'] }],
    })
    expect(sent().facts?.stores).toEqual([{ signal: 'metrics', kind: 'prometheus' }, { signal: 'logs', kind: 'loki' }])
    expect(sent().actions).toEqual(['set_query', 'set_time_range'])
  })

  it('says there is no store, and sends the list as none rather than as empty or failed', async () => {
    const s = screen({ source: reading(undefined, { metricNames: async () => ({ names: [], truncated: false, missing: true }) }) })
    await s.press('x')
    expect(sent().facts?.lists?.[0]).toMatchObject({ of: 'metrics', state: 'none' })
    expect(told(s).map((n) => n.id)).toContain('no_store')
  })

  it('says whose namespaces the names of a restricted person are of', async () => {
    const s = screen({ source: reading(undefined, { metricNames: async () => ({ names: ['up'], truncated: false, namespaces: ['a', 'b'] }) }) })
    await s.press('x')
    expect(told(s).find((n) => n.id === 'own_namespaces')?.args).toEqual({ names: ['a', 'b'] })
  })

  it('sets the time range an answer asks for, and Undo brings the old one back', async () => {
    post.mockResolvedValue(reply({ say: 'last day', actions: [{ id: 'set_time_range', args: { from: 'now-15m', to: 'now' } }] }))
    const onRange = vi.fn()
    const restore = vi.fn()
    const s = screen({ draft: 'up', onRange, holdScreen: () => restore } as never)
    await s.press('show a quarter')
    expect(onRange).toHaveBeenLastCalledWith('now-15m', 'now')
    expect(s.onDraft).not.toHaveBeenCalled()
    expect(s.texts('explore-ai-say')).toEqual(['last day'])
    ;(s.find('explore-ai-undo')[0].props as { onClick: () => void }).onClick()
    expect(onRange).toHaveBeenCalledTimes(1)
    expect(restore.mock.calls).toEqual([[{ from: 'now-1h', to: 'now' }, { from: 'now-15m', to: 'now' }]])
    expect(s.find('explore-ai-undo')).toHaveLength(0)
  })

  it('sets the range on the page as it is when the answer comes, not as it was when the button was pressed', async () => {
    let answerIt = (_: unknown) => {}
    post.mockReturnValue(new Promise((r) => { answerIt = r }))
    const old = vi.fn()
    const now = vi.fn()
    const s = screen({ draft: 'up', onRange: old })
    const pressed = s.press('show a quarter')
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    // the person ran another query meanwhile: the page's setter is a new one
    s.props.onRange = now
    s.draw()
    answerIt(reply({ say: 'last day', actions: [{ id: 'set_time_range', args: { from: 'now-15m', to: 'now' } }] }))
    await pressed
    expect(old).not.toHaveBeenCalled()
    expect(now).toHaveBeenCalledWith('now-15m', 'now')
  })

  it('writes with the found names from the box as it is at the press', async () => {
    post.mockResolvedValue(reply({ actions: [], say: '', look_for: [{ list: 'metrics', word: 'queue' }] }))
    const s = screen({ draft: 'up', source: reading(undefined, { metricNames: async (w: string) => (w === 'queue' ? { names: ['jobs_queue_depth'], truncated: false } : { names: ['up'], truncated: true }) }) })
    // "Refine this query": the box's query goes with the words
    ;(s.find('explore-ai-text')[0].props as { onChange: (e: unknown) => void }).onChange({ target: { value: 'depth' } })
    ;(s.find('explore-ai-refine')[0].props as { onClick: () => void }).onClick()
    await vi.waitFor(() => { s.draw(); expect(told(s).some((n) => n.id === 'names_found')).toBe(true) })
    s.props.draft = 'up{job="mine"}'
    s.draw()
    post.mockResolvedValue(reply())
    told(s).find((n) => n.id === 'names_found')!.action!.run()
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    expect((sent() as unknown as { panel: { queries: { expr: string }[] } }).panel.queries[0].expr).toBe('up{job="mine"}')
  })

  it('keeps what the person typed over the fitted query when they press for the model’s own, one Undo away', async () => {
    const asked = '{app="a"} | detected_level="error"'
    post.mockResolvedValue(reply({ actions: [set(asked)] }))
    const levels = async (query?: string) => ({ lines: 100, with_level: query ? 0 : 100, name: 'detected_level', kind: 'stream', values: [], metadata_names: [], filters: { error: '| detected_level="error"' }, text_filters: { error: '|= "error"' }, unclassified: [] })
    const s = screen({ store: 'loki', source: reading(undefined, { levels }) })
    await s.press('errors')
    s.props.draft = '{app="mine"} |= "error"'
    s.draw()
    told(s).find((n) => n.action?.id === 'undoText')!.action!.run()
    expect(s.onDraft).toHaveBeenLastCalledWith(asked)
    ;(s.find('explore-ai-undo')[0].props as { onClick: () => void }).onClick()
    expect(s.onDraft).toHaveBeenLastCalledWith('{app="mine"} |= "error"')
  })

  it('offers the names a word of the model found, and calls the model again only by the person’s press', async () => {
    post.mockResolvedValue(reply({ actions: [], say: 'no such name', look_for: [{ list: 'metrics', word: 'queue' }] }))
    const s = screen({ source: reading(undefined, { metricNames: async (w: string) => (w === 'queue' ? { names: ['jobs_queue_depth'], truncated: false } : { names: ['up'], truncated: true }) }) })
    await s.press('depth')
    expect(post).toHaveBeenCalledTimes(1)
    const offer = told(s).find((n) => n.id === 'names_found')!
    expect(offer.args).toMatchObject({ names: ['jobs_queue_depth'] })
    post.mockResolvedValue(reply())
    offer.action!.run()
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(sent().metrics).toContain('jobs_queue_depth'))
  })

  it('holds a level filter to what the lines carry, with the model’s own query one press away', async () => {
    const asked = '{app="a"} | detected_level="error"'
    post.mockResolvedValue(reply({ actions: [set(asked)] }))
    const levels = async (query?: string) => ({ lines: 100, with_level: query ? 0 : 100, name: 'detected_level', kind: 'stream', values: [], metadata_names: ['detected_level'], filters: { error: '| detected_level="error"' }, text_filters: { error: '|= "error"' }, unclassified: [] })
    const s = screen({ store: 'loki', source: reading(undefined, { levels }) })
    await s.press('errors')
    expect(s.onDraft).toHaveBeenLastCalledWith('{app="a"} |= "error"')
    expect(sent().facts).toMatchObject({ levels: { name: 'detected_level' } })
    told(s).find((n) => n.action?.id === 'undoText')!.action!.run()
    expect(s.onDraft).toHaveBeenLastCalledWith(asked)
  })
})

describe('the run, the card and the two ways of writing', () => {
  const change = (s: ReturnType<typeof screen>, value: string) => (s.find('explore-ai-text')[0].props as { onChange: (e: unknown) => void }).onChange({ target: { value } })
  const click = (s: ReturnType<typeof screen>, id: string) => (s.find(id)[0].props as { onClick: () => void }).onClick()
  const card = (s: ReturnType<typeof screen>) => s.part(AnswerCard) as unknown as { query: string; before?: string; notRun?: string; onFix: (q: string) => void } | undefined
  const runs = () => {
    const undo = vi.fn()
    const holdScreen = vi.fn(() => undo)
    const runAnswer = vi.fn((_q: string, _range?: unknown, block?: unknown) => ({ block: (block ?? null) as never }))
    return { runAnswer, holdScreen, undo }
  }
  const panelOf = (n = -1) => (post.mock.calls.at(n)?.[1] as { panel: { queries: { expr: string }[] }; facts: Record<string, unknown> })

  it('runs the query it put in once, with one request to the model, and Undo takes the run back', async () => {
    const { runAnswer, holdScreen, undo } = runs()
    const s = screen({ runAnswer, holdScreen } as never)
    await s.press('x')
    expect(post).toHaveBeenCalledTimes(1)
    expect(runAnswer.mock.calls).toEqual([['up', undefined, undefined]])
    expect(card(s)).toMatchObject({ query: 'up', notRun: undefined })
    click(s, 'explore-ai-undo')
    expect(undo).toHaveBeenCalledTimes(1)
    expect(card(s)).toBeUndefined()
  })

  it.each([
    ['a namespace that is not listed', reply({ actions: [set('up{namespace="gone"}')], namespace_unchecked: ['gone'] }), 'held'],
    ['a query that does not parse', reply({ actions: [set('sum(rate(up[5m])')] }), 'syntax'],
  ])('asks for no run of %s', async (_, answer, why) => {
    get.mockResolvedValue({ data: [{ name: 'web' }] })
    post.mockResolvedValue(answer)
    const { runAnswer } = runs()
    const s = screen({ runAnswer } as never)
    await s.press('x')
    expect(runAnswer.mock.calls[0][2]).toBe(why)
    expect(card(s)?.notRun).toBe(`dashboards.aiCard.why.${why}`)
  })

  it('drops an answer asked in a namespace that is not picked any more', async () => {
    let done: (v: unknown) => void = () => undefined
    post.mockReturnValue(new Promise((r) => { done = r }))
    const { runAnswer } = runs()
    const s = screen({ draft: 'q0', namespace: 'a', runAnswer } as never)
    const running = s.press('x')
    await vi.waitFor(() => expect(post).toHaveBeenCalled())
    s.props.namespace = 'b'
    s.draw()
    done(reply())
    await running
    expect(s.onDraft).not.toHaveBeenCalled()
    expect(runAnswer).not.toHaveBeenCalled()
  })

  it('drops an answer asked of a store name that is not the one any more, and says so', async () => {
    let done: (v: unknown) => void = () => undefined
    post.mockReturnValue(new Promise((r) => { done = r }))
    const s = screen({ draft: 'q0' } as never)
    const running = s.press('x')
    await vi.waitFor(() => expect(post).toHaveBeenCalled())
    s.props.source = { ...s.props.source, scope: { cluster: 'c1', source: 'other' } } as never
    s.draw()
    done(reply())
    await running
    s.draw()
    expect(s.onDraft).not.toHaveBeenCalled()
    expect(s.find('explore-ai-notice')).toHaveLength(1)
  })

  it('"Write new" leaves the box’s query out; "Refine this query" sends it with the words that made it', async () => {
    const s = screen({ draft: 'old{a="1"}' })
    change(s, 'new one')
    click(s, 'explore-ai-refine')
    await vi.waitFor(() => expect(card(s)).toBeDefined())
    expect(panelOf().panel.queries[0].expr).toBe('old{a="1"}')
    expect(card(s)?.before).toBe('old{a="1"}')
    post.mockResolvedValue(reply({ actions: [set('up{job="b"}')] }))
  })

  it('after an answer Enter refines, and the other button writes anew without the query', async () => {
    const s = screen()
    await s.press('requests')
    expect(card(s)?.query).toBe('up')
    const write = s.find('explore-ai-write')[0].props as { type: string }
    expect(write.type).toBe('button')
    expect((s.find('explore-ai-refine')[0].props as { type: string }).type).toBe('submit')
    post.mockResolvedValue(reply({ actions: [set('up{job="b"}')] }))
    change(s, 'only b')
    const form = elementsOf(s.draw(), (_, t) => t === 'form')[0].props as { onSubmit: (e: unknown) => void }
    form.onSubmit({ preventDefault: () => undefined })
    await vi.waitFor(() => { s.draw(); expect(card(s)?.query).toBe('up{job="b"}') })
    expect(panelOf().panel.queries[0].expr).toBe('up')
    expect(panelOf().facts.made_from).toBe('requests')
    change(s, 'memory')
    click(s, 'explore-ai-write')
    await vi.waitFor(() => { s.draw(); expect(post).toHaveBeenCalledTimes(3) })
    expect(panelOf().panel.queries[0].expr).toBe('')
    expect(panelOf().facts.made_from).toBeUndefined()
  })

  it.each([['the answer\'s range', false], ['the range picked since the answer', true]])('runs a fix of the card on %s', async (_, picked) => {
    post.mockResolvedValue(reply({ actions: [set('up'), { id: 'set_time_range', args: { from: 'now-15m', to: 'now' } }] }))
    const runAnswer = vi.fn(() => ({ block: 'edited' as never }))
    const s = screen({ runAnswer } as never)
    await s.press('x')
    if (picked) Object.assign(s.props, { range: { from: 'now-6h', to: 'now' } })
    card(s)!.onFix('rate(up[5m])')
    expect(runAnswer).toHaveBeenLastCalledWith('rate(up[5m])', picked ? undefined : { from: 'now-15m', to: 'now' }, undefined)
  })

  it('writes and runs a fix of the card on the person’s press', async () => {
    const { runAnswer } = runs()
    const s = screen({ runAnswer } as never)
    await s.press('x')
    card(s)!.onFix('rate(up[5m])')
    expect(s.props.draft).toBe('rate(up[5m])')
    expect(runAnswer).toHaveBeenLastCalledWith('rate(up[5m])', undefined, undefined)
    expect(post).toHaveBeenCalledTimes(1)
  })
})
