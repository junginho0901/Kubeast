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
import { unfilledOf } from './exploreAi'
import type { ObsSources } from '@/utils/obsSources'
import type { CompletionSource } from './source'
import type { QueryStore } from './completion'

// What Explore's AI line says and sends of what the screen knows: the model's questions as choices, what was not put in
// and why, a list that was not read, an empty result, and the count per question.

const obs = { write: 'on', metrics: { state: 'on', shared: false }, logs: { state: 'on', readable: true, stores: ['loki'], names: { namespace: 'ns' } }, traces: { state: 'off', readable: true } } as unknown as ObsSources
const reading = (failed?: string) => ({ suggest: async () => ({ items: [{ kind: 'metric', label: 'up', insert: 'up' }], failed }), attributeNames: async () => ['app'] }) as unknown as CompletionSource

const set = (expr: string) => ({ id: 'set_query', args: { ref_id: 'A', expr } })
const reply = (over: Record<string, unknown> = {}) => ({ data: { say: 'I set it.', actions: [set('up')], ask: [], dropped: [], tries: 1, ...over } })

interface Props {
  onStore?: (next: QueryStore) => void; draft: string; store: QueryStore; error: string; empty: boolean; source: CompletionSource; onRange?: (from: string) => void }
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
  it('E58: says the metric names could not be read', async () => {
    const s = screen({ source: reading('500') })
    await s.press('restarts of shop')
    expect(s.texts('explore-ai-notice')).toEqual(['dashboards.ai.namesUnread 500'])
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

  it('keeps what the person typed while the answer was awaited: Undo, and Undo again', async () => {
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
    expect(s.props.draft).toBe('up')
    press1(s, 'explore-ai-undo')
    expect(s.props.draft).toBe('typed meanwhile')
    expect(s.find('explore-ai-undo')).toHaveLength(0)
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
