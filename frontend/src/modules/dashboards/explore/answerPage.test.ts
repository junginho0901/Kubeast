import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'

import { mount, type Mounted } from '@/testing/renderTest'

// The real Explore page, pressed as a person presses it: what an answer of the AI reads, shows and gives back.

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn(), labels: vi.fn(), metrics: vi.fn(), logql: vi.fn(), logLabels: vi.fn(), logMetric: vi.fn() }))
const net = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }))
const seen = vi.hoisted(() => ({ box: '', type: (_: string) => {}, visible: true, panel: null as null | { fieldDefaults?: { unit?: string } } }))
vi.mock('@/modules/dashboards/api', () => ({ queryApi: api, traceApi: { tags: vi.fn(async () => ({ scopes: {} })), search: vi.fn(), metrics: vi.fn() }, QUERY_BASE: '/obs', dashboardsApi: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn() } }))
vi.mock('@/services/api/client', async (orig) => ({ ...(await orig<object>()), client: net, default: net }))
vi.mock('@/modules/dashboards/PanelFrame', () => ({ default: (p: { panel: typeof seen.panel }) => { seen.panel = p.panel; return createElement('div', { 'data-testid': 'result-panel' }) } }))
vi.mock('@/modules/dashboards/explore/QueryEditor', () => ({ default: (p: { value: string; onChange: (v: string) => void }) => { seen.box = p.value; seen.type = p.onChange; return null } }))
vi.mock('@/modules/dashboards/explore/QueryBox', () => ({ default: () => null }))
vi.mock('@/modules/dashboards/screenHooks', async (o) => ({ ...(await o<object>()), usePageVisible: () => seen.visible, useWidth: () => [{ current: null }, 800], useAfter: () => false }))

import { MemoryRouter, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from '@/modules/dashboards/strings'
import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx } from '@/components/PageContext'
import ExplorePage from './ExplorePage'
import { clearHeldReads } from '../incremental'

const pageContext = {
  pageType: 'other', pageTitle: '', path: '/explore', registerLayer: () => {}, unregisterLayer: () => {}, consumeContextChanged: () => false,
  getSnapshot: () => ({ pageType: 'other', pageTitle: '', path: '/explore', snapshotAt: '', contextChanged: false, overlays: [] }),
}
const series = (...values: number[]) => ({ metric: { pod: 'a' }, points: values.map((v, i) => ({ t: Math.floor(Date.now() / 60_000) * 60 - 600 + i * 60, v })) })
const q = (expr: string) => ({ id: 'set_query', args: { ref_id: 'A', expr } })
const reply = (over: Record<string, unknown> = {}) => ({ data: { say: 'I set it.', actions: [q('sum(up)')], ask: [], dropped: [], tries: 1, model: 'm', ...over } })

let page: { m: Mounted; at: { search: string } } | undefined

async function open(address: string, logs = 'loki') {
  const i18n = i18next.createInstance()
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
  const perms = ['resource.dashboard.read', 'resource.dashboard.write', 'resource.prometheus.read', 'resource.pod.read', 'ai.tool.dashboards_assist']
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': perms, 'kind-b': perms }, cluster_namespaces: {} })
  qc.setQueryData(['clusters-accessible'], [{ id: 'kind-a', display_name: 'Kind A' }, { id: 'kind-b', display_name: 'Kind B' }])
  for (const c of ['kind-a', 'kind-b']) {
    qc.setQueryData(['cluster-features', c], { ai: { enabled: true }, logSearch: { enabled: true, clusters: ['kind-a', 'kind-b'], backend: logs }, traceStore: { enabled: true, clusters: ['kind-a', 'kind-b'], backend: 'jaeger' } })
    qc.setQueryData(['obs-prometheus-status', c], { available: true })
  }
  const at = { search: '' }
  const Where = () => { at.search = useLocation().search; return null }
  const tree = (cluster: string) => createElement(MemoryRouter, { initialEntries: [address] },
    createElement(QueryClientProvider, { client: qc },
      createElement(I18nextProvider, { i18n },
        createElement(ClusterContext.Provider, { value: { currentCluster: cluster, setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } as never },
          createElement(PageContextCtx.Provider, { value: pageContext as never }, createElement(ExplorePage), createElement(Where))))))
  const m = await mount(tree('kind-a'))
  page = { m, at }
  await settle()
  return { m, tree }
}
const settle = async () => { for (let i = 0; i < 4; i++) await page!.m.settle() }
const press = async (id: string) => { await page!.m.click(page!.m.find(id)!); await settle() }
const text = (id: string) => page!.m.find(id)?.textContent ?? null
const params = () => Object.fromEntries(new URLSearchParams(page!.at.search))
const words = (v: string) => page!.m.change(page!.m.find('explore-ai-text')!, v)
// Enter in the AI line: the form's own submit
const ask = async (v: string) => {
  await words(v)
  const form = page!.m.findAll((n) => n.nodeName === 'FORM').find((f) => page!.m.props(f).onSubmit && f.textContent.includes('Ask AI'))
    ?? page!.m.findAll((n) => n.nodeName === 'FORM')[0]
  await act(async () => { (page!.m.props(form) as { onSubmit: (e: unknown) => void }).onSubmit({ preventDefault() {} }) })
  await settle()
}
const type = async (v: string) => { await act(async () => { seen.type(v) }); await settle() }
const reads = () => api.range.mock.calls.map((c) => c[1] as string)
const later = () => { let done: (v: unknown) => void = () => undefined; const p = new Promise((r) => { done = r }); return { p, done } }

beforeEach(() => {
  // a read another test kept would ask for its newest part only, and a long read would look short
  clearHeldReads()
  for (const f of [...Object.values(api), net.post, net.get]) f.mockReset()
  api.range.mockImplementation(async () => ({ available: true, results: [series(1, 2)] }))
  api.instant.mockResolvedValue({ available: true, results: [] })
  api.metrics.mockResolvedValue({ available: true, metrics: [{ name: 'http_requests_total', type: 'counter', help: 'H.' }], truncated: false })
  api.labels.mockResolvedValue({ names: ['pod', 'job'] })
  net.get.mockResolvedValue({ data: [{ name: 'web' }] })
  net.post.mockResolvedValue(reply())
  seen.visible = true
  seen.box = ''
  seen.panel = null
})
afterEach(async () => { await page?.m.unmount(); page = undefined })

describe('an answer of the AI on the Explore page', () => {
  it('is read once, said on its card, and Undo puts the box and the result back', async () => {
    await open('/explore?store=prometheus&expr=up')
    api.range.mockClear()
    await ask('how many')
    expect(reads()).toEqual(['sum(up)'])
    expect(text('ai-card-result')).toContain('1 series')
    await press('explore-ai-undo')
    expect(seen.box).toBe('up')
    expect(params().expr).toBe('up')
  })

  it('takes its result off the screen at Undo where none was there before', async () => {
    await open('/explore?store=prometheus')
    await ask('how many')
    expect(page!.m.find('result-panel')).toBeTruthy()
    await press('explore-ai-undo')
    expect(page!.m.find('result-panel')).toBeFalsy()
    expect(seen.box).toBe('')
  })

  it('gives the panel the unit of what the query counts', async () => {
    net.post.mockResolvedValue(reply({ actions: [q('sum(process_resident_memory_bytes)')] }))
    await open('/explore?store=prometheus')
    await ask('memory')
    expect(seen.panel?.fieldDefaults?.unit).toBe('bytes')
  })

  it.each([
    ['a Namespace that is not listed', reply({ actions: [q('up{namespace="gone"}')], namespace_unchecked: ['gone'] }), 'namespace that is not listed'],
    ['a query that does not parse', reply({ actions: [q('sum(rate(up[5m])')] }), 'does not parse'],
    ['a query that may be of another language', reply({ actions: [q('{app="web"} | level="error"')] }), 'query language'],
    ['a longer range', reply({ actions: [q('sum(up)'), { id: 'set_time_range', args: { from: 'now-30d', to: 'now' } }] }), 'now-30d'],
  ])('is not read for %s', async (name, answer, said) => {
    net.post.mockResolvedValue(answer)
    await (name.includes('language') ? open('/explore?store=victorialogs', 'victorialogs') : open('/explore?store=prometheus'))
    await ask('x')
    expect(reads()).toEqual([])
    expect(api.logql).not.toHaveBeenCalled()
    expect(text('ai-card-result')).toContain(said)
    expect(page!.m.find('explore-ai-run')).toBeTruthy()
  })

  it('is not read in a hidden tab', async () => {
    seen.visible = false
    await open('/explore?store=prometheus')
    await ask('x')
    expect(reads()).toEqual([])
    expect(text('ai-card-result')).toContain('not visible')
  })

  it('says the page’s own reason where a press of Run would read nothing', async () => {
    net.post.mockResolvedValue(reply({ actions: [q('{} | rate()')] }))
    await open('/explore?store=tempo')
    await ask('rate of spans')
    expect(text('ai-card-result')).toContain('Jaeger')
  })

  it('leaves a longer range and the result on screen until Run applies both, and Undo gives them back', async () => {
    net.post.mockResolvedValue(reply({ actions: [q('sum(up)'), { id: 'set_time_range', args: { from: 'now-30d', to: 'now' } }] }))
    await open('/explore?store=prometheus&expr=up')
    api.range.mockClear()
    await ask('x')
    expect(reads()).toEqual([])
    expect([seen.box, params().expr, params().from ?? 'now-1h']).toEqual(['sum(up)', 'up', 'now-1h'])
    expect(page!.m.find('ai-card')).toBeTruthy()
    await press('explore-ai-run')
    expect(reads()).toEqual(['sum(up)'])
    expect(params()).toMatchObject({ expr: 'sum(up)', from: 'now-30d' })
    await press('explore-ai-undo')
    expect([seen.box, params().expr, params().from]).toEqual(['up', 'up', 'now-1h'])
  })

  it('goes back to where the first answer started, after a fix of the card too, and keeps a split made since', async () => {
    net.post.mockResolvedValue(reply({ actions: [q('sum(http_requests_total)')] }))
    await open('/explore?store=prometheus&expr=up')
    await ask('requests')
    await press('ai-card-fix-rate')
    expect(seen.box).toContain('rate(')
    expect(text('explore-ai-said')).toContain('requests')
    await press('explore-split-open')
    await press('explore-ai-undo')
    expect([seen.box, params().expr, params().split]).toEqual(['up', 'up', '1'])
    expect(page!.m.find('explore-ai-undo')).toBeFalsy()
  })

  it('keeps the words that made a query after "Fix with AI"', async () => {
    api.range.mockResolvedValue({ available: true, results: [] })
    // a query no other test reads: a read already kept would not be empty
    net.post.mockResolvedValue(reply({ actions: [q('count(nothing_here)')] }))
    await open('/explore?store=prometheus')
    await ask('how many')
    net.post.mockResolvedValue(reply({ actions: [q('avg(up)')] }))
    await press('explore-ai-fix')
    expect(net.post.mock.calls.at(-1)![1].facts.made_from).toBe('how many')
    expect(text('explore-ai-said')).toContain('how many')
  })

  it('goes back past two answers at once', async () => {
    await open('/explore?store=prometheus&expr=up')
    await ask('one')
    net.post.mockResolvedValue(reply({ actions: [q('avg(up)')] }))
    await ask('two')
    await press('explore-ai-undo')
    expect([seen.box, params().expr]).toEqual(['up', 'up'])
  })

  it('keeps a box typed in while awaiting, and putting the answer in after all applies its range', async () => {
    const wait = later()
    net.post.mockReturnValue(wait.p)
    await open('/explore?store=prometheus&expr=up')
    await ask('x')
    await type('mine')
    api.range.mockClear()
    wait.done(reply({ actions: [q('sum(up)'), { id: 'set_time_range', args: { from: 'now-15m', to: 'now' } }] }))
    await settle()
    expect(seen.box).toBe('mine')
    expect(reads()).toEqual([])
    await press('explore-ai-put')
    expect(seen.box).toBe('sum(up)')
    expect(params()).toMatchObject({ expr: 'sum(up)', from: 'now-15m' })
  })

  it('leaves a range picked after the answer alone when its query is put in after all', async () => {
    const wait = later()
    net.post.mockReturnValue(wait.p)
    await open('/explore?store=prometheus&expr=up')
    await ask('x')
    await type('mine')
    wait.done(reply({ actions: [q('sum(up)'), { id: 'set_time_range', args: { from: 'now-15m', to: 'now' } }] }))
    await settle()
    await press('explore-range-zoom-out')
    const picked = params().from
    await press('explore-ai-put')
    expect(params()).toMatchObject({ expr: 'sum(up)', from: picked })
    expect(picked).not.toBe('now-15m')
  })

  it('keeps the words typed while the answer was awaited', async () => {
    const wait = later()
    net.post.mockReturnValue(wait.p)
    await open('/explore?store=prometheus')
    await ask('first words')
    await words('the next words')
    wait.done(reply())
    await settle()
    expect(page!.m.props(page!.m.find('explore-ai-text')!).value).toBe('the next words')
  })

  it('says an answer was dropped because the cluster changed', async () => {
    const wait = later()
    net.post.mockReturnValue(wait.p)
    const { m, tree } = await open('/explore?store=prometheus')
    await ask('x')
    await m.render(tree('kind-b'))
    wait.done(reply())
    await settle()
    expect(seen.box).toBe('')
    expect(text('explore-ai-status')).toContain('cluster changed')
  })
})

describe('the range of an answer against the screen as it is now', () => {
  const range = (from: string) => ({ id: 'set_time_range', args: { from, to: 'now' } })
  const after = (minutes: number) => { const then = Date.now() + minutes * 60_000; vi.spyOn(Date, 'now').mockImplementation(() => then) }
  afterEach(() => vi.restoreAllMocks())

  it('Undo after the card’s Run keeps the range the person chose before it', async () => {
    net.post.mockResolvedValue(reply({ actions: [q('sum(up)'), range('now-30d')] }))
    await open('/explore?store=prometheus&expr=up')
    await ask('x')
    await press('explore-range-zoom-out')
    const chosen = from()
    await press('explore-ai-run')
    await press('explore-ai-undo')
    expect(from()).toBe(chosen)
    expect(chosen).not.toBe('now-1h')
  })

  it('Undo keeps a range chosen between two answers', async () => {
    net.post.mockResolvedValue(reply({ actions: [q('sum(up)'), range('now-15m')] }))
    await open('/explore?store=prometheus&expr=up')
    await ask('one')
    await press('explore-range-zoom-out')
    const chosen = from()
    net.post.mockResolvedValue(reply({ actions: [q('avg(up)'), range('now-5m')] }))
    await ask('two')
    await press('explore-ai-undo')
    expect(from()).toBe(chosen)
  })

  it.each([
    ['a range only', [range('now-1h')], 'up'],
    ['the query and range on screen', [q('up'), range('now-1h')], 'up'],
  ])('reads once for %s whose time has moved on, and not before', async (_, actions, expr) => {
    net.post.mockResolvedValue(reply({ actions }))
    await open('/explore?store=prometheus&expr=up')
    api.range.mockClear()
    await ask('now')
    expect(reads()).toEqual([])
    expect(text('explore-ai-status')).toContain('already now-1h')
    after(40)
    await ask('again')
    expect(reads()).toEqual([expr])
    expect(text('explore-ai-status')).toContain('was set to now-1h')
  })

  it.each([
    ['the query and range on screen', [q('up'), range('now-2d')]],
    ['a range only', [range('now-2d')]],
    ['the same query with no range', [q('up')]],
  ])('leaves a range longer than a day to the press, for %s', async (_, actions) => {
    net.post.mockResolvedValue(reply({ actions }))
    await open('/explore?store=prometheus&expr=up&from=now-2d&to=now')
    after(40)
    api.range.mockClear()
    await ask('x')
    expect(reads()).toEqual([])
    expect(text('explore-ai-held-range')).toContain('was read earlier')
    expect(text('explore-ai-apply-range')).toBe('Read again')
    const undo = !!page!.m.find('explore-ai-undo')
    await press('explore-ai-apply-range')
    expect(reads()).toEqual(['up'])
    expect(!!page!.m.find('explore-ai-undo')).toBe(undo)
    expect(page!.m.find('explore-ai-held-range')).toBeFalsy()
  })

  it.each([
    ['with its range', [q('up'), range('now-1h')]],
    ['with no range', [q('up')]],
  ])('offers to read again where the last read was heavy and the same query comes %s', { timeout: 60_000 }, async (_, actions) => {
    // a read the screen measures as heavy: over two seconds from send to answer
    api.range.mockImplementation(() => new Promise((r) => setTimeout(() => r({ available: true, results: [series(1, 2)] }), 2100)))
    net.post.mockResolvedValue(reply({ actions }))
    await open('/explore?store=prometheus&expr=up')
    await act(async () => { await new Promise((r) => setTimeout(r, 2300)) })
    await settle()
    after(40)
    api.range.mockClear()
    await ask('x')
    expect(reads()).toEqual([])
    expect(text('explore-ai-held-range')).toContain('was read earlier')
    await press('explore-run')
    expect(page!.m.find('explore-ai-held-range')).toBeFalsy()
  })

  // the card draws from the result, which its read gives a moment after the answer
  const drawn = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 200)) }); await settle() }
  // the minutes passed here would read the person again from this harness, whose every address answers namespaces
  const namespacesOnly = () => net.get.mockImplementation((url: string) => (url.includes('namespaces') ? Promise.resolve({ data: [{ name: 'web' }] }) : new Promise(() => undefined)))
  const chooseLastHour = async () => {
    await press('dashboard-time-range')
    const found = page!.m.findAll((n) => n.textContent === 'Last 1h' && typeof (page!.m.props(n) as Record<string, unknown>).onClick === 'function')
    await page!.m.click(found[found.length - 1])
    await settle()
  }
  // the range kept for "Read again" is of the screen when it was offered: a fix of the card reads the one on screen now
  it.each([
    ['a longer one', 'no range', [q('http_requests_total')], () => press('explore-range-zoom-out')],
    ['a longer one', 'the range on screen', [q('http_requests_total'), range('now-2d')], () => press('explore-range-zoom-out')],
    ['a shorter one', 'no range', [q('http_requests_total')], chooseLastHour],
    ['the same one', 'no range', [q('http_requests_total')], async () => {}],
  ])('a fix of the card keeps the range chosen since, %s, where the answer set %s', async (_, __, actions, choose) => {
    namespacesOnly()
    net.post.mockResolvedValue(reply({ actions }))
    await open('/explore?store=prometheus&expr=http_requests_total&from=now-2d&to=now')
    after(4)
    await ask('x')
    await drawn()
    await choose()
    await drawn()
    const chosen = from()
    api.range.mockClear()
    await press('ai-card-fix-rate')
    await drawn()
    expect(from()).toBe(chosen)
    expect(reads().length).toBeGreaterThan(0)
    expect(text('ai-card-result') ?? '').not.toContain('answer set')
  })

  it('the card\'s Run reads on the range chosen since the offer, and its words name no range of the answer', async () => {
    namespacesOnly()
    net.post.mockResolvedValue(reply({ actions: [q('up')] }))
    await open('/explore?store=prometheus&expr=up&from=now-2d&to=now')
    after(4)
    await ask('x')
    await type('other')
    await press('explore-run')
    await press('explore-range-zoom-out')
    const chosen = from()
    await type('up')
    await drawn()
    expect(text('ai-card-result') ?? '').not.toContain('answer set')
    api.range.mockClear()
    await press('explore-ai-run')
    await drawn()
    expect(from()).toBe(chosen)
    expect(reads()).toEqual(['up'])
  })

  it('offers to read again after a refused read, and does not say that a result is on screen', async () => {
    api.range.mockImplementation(async () => { throw Object.assign(new Error('too much'), { response: { status: 422, data: { detail: 'too much' } } }) })
    net.post.mockResolvedValue(reply({ actions: [q('up')] }))
    await open('/explore?store=prometheus&expr=up')
    after(40)
    await ask('x')
    expect(text('explore-ai-apply-range')).toBe('Read again')
    expect(text('explore-ai-held-range')).toBeNull()
  })

  it('says on the card that the store sent a warning with nothing', async () => {
    api.range.mockImplementation(async () => ({ available: true, results: [], warnings: ['No StoreAPIs matched for this query'] }))
    net.post.mockResolvedValue(reply({ actions: [q('count(warned_nothing)')] }))
    await open('/explore?store=prometheus')
    await ask('x')
    expect(text('ai-card-result')).toContain('Nothing came back, and the store sent a warning.')
  })

  it('says a held range is not applied, and names Run only where the card has one', async () => {
    net.post.mockResolvedValue(reply({ actions: [range('now-30d')] }))
    await open('/explore?store=prometheus&expr=up')
    await ask('x')
    expect(text('explore-ai-held-range')).toContain('not applied yet')
    expect(text('explore-ai-held-range')).not.toContain('Run')
    net.post.mockResolvedValue(reply({ actions: [q('sum(up)'), range('now-30d')] }))
    await ask('y')
    expect(text('ai-card-result')).toContain('Run applies it')
    const wait = later()
    net.post.mockReturnValue(wait.p)
    await ask('z')
    await type('mine')
    wait.done(reply({ actions: [q('sum(up)'), range('now-30d')] }))
    await settle()
    expect(text('ai-card-result')).toContain('not applied yet')
    expect(text('ai-card-result')).not.toContain('Run applies it')
  })

  it('leaves a shorter range with no query to the press after a read that met a limit', async () => {
    api.range.mockRejectedValue(Object.assign(new Error('too much'), { response: { status: 422 } }))
    net.post.mockResolvedValue(reply({ actions: [range('now-15m')] }))
    await open('/explore?store=prometheus&expr=up')
    api.range.mockClear()
    await ask('x')
    expect(reads()).toEqual([])
    expect(page!.m.find('explore-ai-apply-range')).toBeTruthy()
  })

  it('takes Undo off where the Namespace of a log store changes', async () => {
    net.post.mockResolvedValue(reply({ actions: [q('{app="api"} |= "x"')] }))
    api.logql.mockResolvedValue({ available: true, lines: [], streams: [] })
    const { m } = await open('/explore?store=loki&namespace=api&expr=' + encodeURIComponent('{app="web"}'))
    await ask('x')
    expect(m.find('explore-ai-undo')).toBeTruthy()
    await press('explore-namespace-clear')
    expect(m.find('explore-ai-undo')).toBeFalsy()
  })
})

// Every way an answer can reach the screen, by the range it sets, the panes on screen and what the person does next: what
// is read without a press, and where Undo leaves the screen.
const KINDS = ['query', 'asked again', 'to fill in', 'range only'] as const
const RANGES = { shorter: 'now-15m', same: 'now-1h', longer: 'now-30d' } as const
const ACTIONS = ['nothing', 'the card’s Run', 'the page’s Run', 'another range', 'typing in the box'] as const
const CELLS = KINDS.flatMap((kind) => Object.keys(RANGES).flatMap((range) => [1, 2].flatMap((panes) => ACTIONS.map((action) => ({ kind, range: range as keyof typeof RANGES, panes, action })))))

const AI_QUERY = { query: 'sum(up)', 'asked again': 'up{namespace="shop-api"}', 'to fill in': 'up{pod="<pod>"}', 'range only': 'up' }
const answerOf = (kind: (typeof KINDS)[number], from: string) => {
  const range = { id: 'set_time_range', args: { from, to: 'now' } }
  if (kind === 'query') return reply({ actions: [q(AI_QUERY.query), range] })
  if (kind === 'to fill in') return reply({ actions: [q(AI_QUERY[kind]), range] })
  if (kind === 'range only') return reply({ actions: [range] })
  return reply({
    actions: [range], dropped: [{ id: 'set_query', reason: 'namespace_not_listed' }],
    namespace_held: [{ ref_id: 'A', names: ['shop'], expr: 'up{namespace="shop"}', choices: [{ name: 'shop-api', expr: AI_QUERY[kind] }] }],
  })
}
// the reads since the last call, by the pane: the linked second one reads `heavy_metric`
const taken = () => {
  const calls = api.range.mock.calls.map((c) => ({ expr: c[1] as string, span: (c[3] as number) - (c[2] as number) }))
  api.range.mockClear()
  return { main: calls.filter((c) => c.expr !== 'heavy_metric'), second: calls.filter((c) => c.expr === 'heavy_metric') }
}
const exprs = (of: { expr: string }[]) => of.map((c) => c.expr)
const has = (id: string) => !!page!.m.find(id)
const from = () => params().from ?? 'now-1h'

describe('an answer, what the person does next, and Undo', () => {
  it.each(CELLS)('$kind, $range range, $panes pane(s), then $action', async ({ kind, range, panes, action }) => {
    net.post.mockResolvedValue(answerOf(kind, RANGES[range]))
    await open(`/explore?store=prometheus&expr=up${panes === 2 ? '&split=1&split_store=prometheus&split_expr=heavy_metric' : ''}`)
    taken()

    await ask('x')
    const answered = taken()
    const unasked = kind === 'query' ? (range === 'longer' ? [] : [AI_QUERY.query]) : kind === 'range only' && range === 'shorter' ? ['up'] : []
    expect(exprs(answered.main)).toEqual(unasked)
    const atOnce = range === 'shorter' && (kind === 'query' || kind === 'range only')
    expect(exprs(answered.second)).toEqual(panes === 2 && atOnce ? ['heavy_metric'] : [])
    expect(from()).toBe(atOnce ? RANGES.shorter : 'now-1h')

    const held = kind === 'asked again' || kind === 'to fill in'
    if (held && (action === 'the card’s Run' || action === 'the page’s Run')) await press(kind === 'asked again' ? 'ai-namespace-choice' : 'ai-fill-in-put')
    let applied = false
    if (action === 'the card’s Run') {
      const button = has('explore-ai-run') ? 'explore-ai-run' : has('explore-ai-apply-range') ? 'explore-ai-apply-range' : ''
      expect(!!button).toBe(held || range === 'longer')
      if (button) {
        await press(button)
        applied = range === 'longer'
        expect(from()).toBe(RANGES[range])
      }
    } else if (action === 'the page’s Run') await press('explore-run')
    else if (action === 'another range') await press('explore-range-zoom-out')
    else if (action === 'typing in the box') await type('mine')
    const acted = taken()
    // a longer range is read by the card's press and by nothing else (a read already kept asks only for its newest part)
    if (applied) expect(exprs(acted.main)).toContain(kind === 'range only' ? 'up' : AI_QUERY[kind])
    else expect([...answered.main, ...answered.second, ...acted.main, ...acted.second].filter((c) => c.span > 86_400)).toEqual([])

    const chose = held && (action === 'the card’s Run' || action === 'the page’s Run')
    const changed = kind === 'query' || chose || atOnce || applied || (held && range === 'shorter' && action === 'the card’s Run')
    expect(has('explore-ai-undo')).toBe(changed)
    if (!changed) return
    const chosen = from()
    await press('explore-ai-undo')
    const undone = taken()
    expect(seen.box).toBe('up')
    expect(params().expr).toBe('up')
    expect(from()).toBe(action === 'another range' ? chosen : 'now-1h')
    expect(params().split).toBe(panes === 2 ? '1' : undefined)
    expect(undone.main.filter((c) => c.expr !== 'up')).toEqual([])
    expect(undone.main.length).toBeLessThanOrEqual(1)
  }, 60_000)
})
