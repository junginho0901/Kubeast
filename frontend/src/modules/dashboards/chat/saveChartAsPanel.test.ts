import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount, textsOf } from '@/testing/fakeHooks'

const api = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn() }))
const listRead = vi.hoisted(() => ({ value: { data: undefined as unknown, isPending: false, isError: false, error: null as unknown } }))
const invalidated = vi.hoisted(() => [] as unknown[])
const access = vi.hoisted(() => ({ cluster: 'kind-a', grants: [] as string[], limited: {} as Record<string, string[]> }))
// the clusters the picker holds (undefined: not read)
const known = vi.hoisted(() => ({ ids: ['kind-a'] as string[] | undefined }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (o ? `${key} ${JSON.stringify(o)}` : key) }) }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => listRead.value,
  useQueryClient: () => ({ invalidateQueries: (f: unknown) => { invalidated.push(f) } }),
}))
vi.mock('../api', () => ({ dashboardsApi: api, queryApi: {}, QUERY_BASE: '/obs' }))
vi.mock('../strings', () => ({}))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: access.cluster }) }))
vi.mock('@/hooks/useKnownClusters', () => ({ useKnownClusters: () => known.ids?.map((id) => ({ id })) }))
vi.mock('@/hooks/usePermission', () => ({
  usePermission: () => ({
    has: (perm: string, cluster?: string) => access.grants.includes(`${perm}@${cluster ?? access.cluster}`),
    namespacesOn: (cluster: string) => access.limited[cluster] ?? null,
  }),
}))

import SaveChartAsPanel from './SaveChartAsPanel'
import AddToDashboardDialog from '../explore/AddToDashboardDialog'
import { Field } from '@/components/ui/Field'
import { CHAT_PANEL_PREFIX, chatPanelOf, chatPanelTitle } from './chatPanel'
import type { Dashboard, DashboardSummary, Panel } from '../model'
import type { ChatChartQuery } from '@/utils/chatChart'
import buttonSource from './SaveChartAsPanel.tsx?raw'
import panelSource from './chatPanel.ts?raw'
import dialogSource from '../explore/AddToDashboardDialog.tsx?raw'
import addSource from '../explore/addToDashboard.ts?raw'

// "Save as panel" under a chat graph: shown by the person's write on the selected cluster, a window that saves the
// graph's query and window (never its points) through the dashboards API alone — a new private dashboard, or an
// existing one read again and saved at the version read — against fake answers of the service.

const WRITE = 'resource.dashboard.write'
const query: ChatChartQuery = {
  store: 'prometheus',
  expr: 'sum by (pod) (rate(container_cpu_usage_seconds_total[5m]))',
  title: 'CPU by pod',
  unit: 'cores',
  range: { from: 'now-6h', to: 'now' },
}
const savedPanel: Panel = {
  kind: 'timeseries',
  title: 'CPU by pod',
  queries: [{ refId: 'A', store: 'prometheus', expr: query.expr }],
  options: { legend: { showLegend: true, displayMode: 'list', placement: 'bottom' } },
  fieldDefaults: { unit: 'short' },
}
const existing: Dashboard = {
  apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
  metadata: { id: 'd1', name: 'web', title: 'Web', scope: { cluster: 'kind-a' }, version: 7 },
  spec: { time: { from: 'now-24h', to: 'now' }, panels: { cpu: { kind: 'stat' }, 'chat-1': { kind: 'text' } }, layout: { items: [{ panel: 'cpu', x: 0, y: 0, w: 24, h: 4 }, { panel: 'chat-1', x: 0, y: 4, w: 24, h: 4 }] } },
}
const envelope = (d: Dashboard) => ({ dashboard: d, visibility: 'shared', owner_user_id: 'u1', created_at: '', updated_at: '' })
const refused = (status: number, detail: string) => Object.assign(new Error(`status ${status}`), { response: { status, data: { detail } } })
const summary = (id: string, title: string, cluster: string): DashboardSummary => ({
  id, name: id, title, folder: '', tags: [], scope: { cluster }, visibility: 'shared', owner_user_id: 'u1', version: 1, updated_at: '',
})

type El = { type: unknown; props: Record<string, unknown> }
const call = (el: El, handler: string, arg: unknown = {}) => (el.props[handler] as (e: unknown) => unknown)(arg)
const settle = () => new Promise((r) => setTimeout(r, 5))

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset()
  invalidated.length = 0
  access.cluster = 'kind-a'
  access.grants = [`${WRITE}@kind-a`]
  access.limited = {}
  known.ids = ['kind-a']
})
afterEach(() => fakeUnmount())

describe('the button', () => {
  const draw = () => fakeRender(() => SaveChartAsPanel({ query, sessionCluster: null }))
  const button = () => elementsOf(draw(), (p) => p['data-testid'] === 'chat-chart-save-panel')

  it('shows to a person who may write dashboards on the selected cluster, as a card action', () => {
    expect(button()).toHaveLength(1)
    expect(button()[0].props.size).toBe('xsmall')
    expect(textsOf(button()[0])).toEqual(['dashboards.chatPanel.button'])
  })

  it('shows for a read of the whole cluster and not for one narrowed to a namespace', () => {
    const at = (q: ChatChartQuery) => elementsOf(fakeRender(() => SaveChartAsPanel({ query: q, sessionCluster: null })), (p) => p['data-testid'] === 'chat-chart-save-panel')
    for (const store of ['loki', 'tempo'] as const) {
      const wide: ChatChartQuery = { ...query, store, kind: store === 'loki' ? 'logs' : 'table' }
      expect(at(wide)).toHaveLength(1)
      expect(at({ ...wide, namespace: 'shop' })).toHaveLength(0)
    }
    expect(at({ ...query, store: 'loki', kind: 'timeseries', namespace: 'shop' })).toHaveLength(0)
  })

  it('shows to no one else: no write there, a write on another cluster, a grant limited to namespaces, no cluster', () => {
    access.grants = ['resource.dashboard.read@kind-a']
    expect(draw()).toBeNull()
    access.grants = [`${WRITE}@kind-b`]
    expect(draw()).toBeNull()
    access.grants = [`${WRITE}@kind-a`]
    access.limited = { 'kind-a': ['web'] }
    expect(draw()).toBeNull()
    access.limited = {}
    access.cluster = ''
    expect(draw()).toBeNull()
  })

  it("opens the window with the graph's query and window, on the selected cluster, above the floating chat", () => {
    expect(elementsOf(draw(), (p) => p.testId === 'chat-panel')).toHaveLength(0)
    call(button()[0], 'onClick')
    const dialog = elementsOf(draw(), (p) => p.testId === 'chat-panel')
    expect(dialog).toHaveLength(1)
    const props = dialog[0].props
    expect(props.panel).toEqual(chatPanelOf(query))
    expect([props.cluster, props.range, props.defaultTitle, props.prefix, props.zIndex, props.note]).toEqual(['kind-a', { from: 'now-6h', to: 'now' }, 'CPU by pod', 'chat', 1400, undefined])
    expect(props.texts).toEqual({
      title: 'dashboards.chatPanel.title', subtitle: 'dashboards.chatPanel.subtitle', save: 'dashboards.chatPanel.save',
      adding: 'dashboards.chatPanel.saving', versionMessage: 'dashboards.chatPanel.versionMessage',
    })
    const mayWrite = props.mayWrite as (c: string) => boolean
    access.limited = { 'kind-c': ['web'] }
    access.grants = [`${WRITE}@kind-a`, `${WRITE}@*`, `${WRITE}@kind-c`]
    expect([mayWrite('kind-a'), mayWrite('*'), mayWrite('kind-b'), mayWrite('kind-c')]).toEqual([true, true, false, false])
    call(dialog[0], 'onClose')
    expect(elementsOf(draw(), (p) => p.testId === 'chat-panel')).toHaveLength(0)
  })
})

describe("the conversation's cluster", () => {
  const draw = (sessionCluster: string | null) => fakeRender(() => SaveChartAsPanel({ query, sessionCluster }))
  const button = (sessionCluster: string | null) => elementsOf(draw(sessionCluster), (p) => p['data-testid'] === 'chat-chart-save-panel')
  const opened = (sessionCluster: string | null) => {
    call(button(sessionCluster)[0], 'onClick')
    return elementsOf(draw(sessionCluster), (p) => p.testId === 'chat-panel')[0].props
  }

  it('is where the panel goes when the console has another cluster selected, and the window names it and says so', () => {
    access.grants = [`${WRITE}@kind-b`]
    const props = opened('kind-b')
    expect(props.cluster).toBe('kind-b')
    expect(props.note).toBe('dashboards.chatPanel.otherCluster {"cluster":"kind-b","selected":"kind-a"}')
  })

  it("asks the write on the conversation's cluster, not on the one selected", () => {
    access.grants = [`${WRITE}@kind-a`]
    expect(draw('kind-b')).toBeNull()
    access.grants = [`${WRITE}@kind-b`]
    access.limited = { 'kind-b': ['web'] }
    expect(draw('kind-b')).toBeNull()
  })

  it('adds no line when it is the cluster selected, or not known (the selected one then)', () => {
    expect([opened('kind-a').cluster, opened('kind-a').note]).toEqual(['kind-a', undefined])
    fakeUnmount()
    expect([opened(null).cluster, opened(null).note]).toEqual(['kind-a', undefined])
  })

  it("is the window's one line above its form", () => {
    const dialogWith = (note?: string) => fakeRender(() => AddToDashboardDialog({
      panel: chatPanelOf(query), cluster: 'kind-b', range: query.range, defaultTitle: chatPanelTitle(query),
      mayWrite: () => true, onClose: vi.fn(), prefix: 'chat', testId: 'chat-panel', zIndex: 1400, note,
    }))
    listRead.value = { data: { items: [], total: 0, more: false }, isPending: false, isError: false, error: null }
    expect(textsOf(elementsOf(dialogWith('ran elsewhere'), (p) => p['data-testid'] === 'chat-panel-note'))).toEqual(['ran elsewhere'])
    fakeUnmount()
    expect(elementsOf(dialogWith(), (p) => p['data-testid'] === 'chat-panel-note')).toHaveLength(0)
  })
})

describe('the cluster the graph ran on', () => {
  // the chat was started on kind-b; the console now has kind-a selected, and a question asked since ran on kind-a
  const draw = (ran: string | undefined, sessionCluster: string | null = 'kind-b') =>
    fakeRender(() => SaveChartAsPanel({ query: { ...query, ...(ran ? { cluster: ran } : {}) }, sessionCluster }))
  const button = (tree: unknown) => elementsOf(tree, (p) => p['data-testid'] === 'chat-chart-save-panel')
  const line = (tree: unknown) => elementsOf(tree, (p) => p['data-testid'] === 'chat-chart-save-panel-elsewhere')

  it("saves a graph that ran on the conversation's cluster there, the window saying the chat was started there", () => {
    access.grants = [`${WRITE}@kind-a`, `${WRITE}@kind-b`]
    call(button(draw('kind-b'))[0], 'onClick')
    const props = elementsOf(draw('kind-b'), (p) => p.testId === 'chat-panel')[0].props
    expect([props.cluster, props.note]).toEqual(['kind-b', 'dashboards.chatPanel.otherCluster {"cluster":"kind-b","selected":"kind-a"}'])
    expect(line(draw('kind-b'))).toHaveLength(0)
  })

  it('saves no graph that ran on another cluster: in place of the button a line names it and says to open a chat there', () => {
    access.grants = [`${WRITE}@kind-a`, `${WRITE}@kind-b`]
    const tree = draw('kind-a')
    expect(button(tree)).toHaveLength(0)
    expect(elementsOf(tree, (p) => p.testId === 'chat-panel')).toHaveLength(0)
    expect(line(tree).map(textsOf)).toEqual([['dashboards.chatPanel.ranElsewhere {"ran":"kind-a","chat":"kind-b"}']])
  })

  it('shows that line only to a person who may write dashboards where the graph ran', () => {
    access.grants = [`${WRITE}@kind-b`]
    expect(draw('kind-a')).toBeNull()
    access.grants = [`${WRITE}@kind-a`, `${WRITE}@kind-b`]
    access.limited = { 'kind-a': ['web'] }
    expect(draw('kind-a')).toBeNull()
  })

  it('says so in the window when no cluster is named and the person has more than one, and names where it saves', () => {
    access.grants = [`${WRITE}@kind-a`]
    const noteWith = (ids: string[] | undefined, ran?: string) => {
      known.ids = ids
      call(button(draw(ran, 'kind-a'))[0], 'onClick')
      const note = elementsOf(draw(ran, 'kind-a'), (p) => p.testId === 'chat-panel')[0].props.note
      fakeUnmount()
      return note
    }
    const unknown = 'dashboards.chatPanel.clusterUnknown {"cluster":"kind-a"}'
    expect(noteWith(['kind-a', 'kind-b'])).toBe(unknown)
    expect(noteWith(undefined)).toBe(unknown)
    expect(noteWith(['kind-a'])).toBeUndefined()
    expect(noteWith(['kind-a', 'kind-b'], 'kind-a')).toBeUndefined()
  })

  it('is the selected one, or not known, as before: the button and its window', () => {
    access.grants = [`${WRITE}@kind-a`]
    expect([button(draw('kind-a', null)), line(draw('kind-a', null))].map((l) => l.length)).toEqual([1, 0])
    access.grants = [`${WRITE}@kind-b`]
    expect([button(draw(undefined)), line(draw(undefined))].map((l) => l.length)).toEqual([1, 0])
  })
})

describe('the panel', () => {
  it("is the query alone as a timeseries in the graph's unit, with nothing of the points drawn", () => {
    expect({ ...chatPanelOf(query), title: 'CPU by pod' }).toEqual(savedPanel)
    expect(chatPanelOf({ ...query, unit: 'bytes' }).fieldDefaults).toEqual({ unit: 'bytes' })
    expect(chatPanelOf({ ...query, unit: 'rate' }).fieldDefaults).toEqual({ unit: 'suffix:/s' })
    expect(chatPanelOf({ ...query, unit: 'seconds' }).fieldDefaults).toEqual({ unit: 's' })
    expect(chatPanelOf({ ...query, unit: '' }).fieldDefaults).toBeUndefined()
    expect(chatPanelTitle({ ...query, title: ' ' })).toBe(query.expr)
    expect(chatPanelTitle({ ...query, title: '', expr: 'x'.repeat(61) })).toBe(`${'x'.repeat(59)}${String.fromCharCode(0x2026)}`)
    expect(CHAT_PANEL_PREFIX).toBe('chat')
  })
})

describe('the window', () => {
  const close = vi.fn()
  const draw = () => fakeRender(() => AddToDashboardDialog({
    panel: chatPanelOf(query), cluster: 'kind-a', range: query.range, defaultTitle: chatPanelTitle(query),
    mayWrite: (c) => c !== '*', onClose: close, prefix: 'chat', testId: 'chat-panel', zIndex: 1400,
    texts: { title: 'chat title', subtitle: 'chat subtitle', save: 'chat save', adding: 'chat saving', versionMessage: 'Panel saved from an AI chat graph' },
  }))
  const byTestId = (id: string) => elementsOf(draw(), (p) => p['data-testid'] === id)
  const frame = () => elementsOf(draw(), (p) => p.testId === 'chat-panel-dialog')[0].props
  const save = () => byTestId('chat-panel-save')[0]
  // a Field hands its control to a function: draw it to reach the box inside
  const newTitle = () => elementsOf(draw(), (_p, type) => type === Field)
    .flatMap((f) => elementsOf((f.props.children as (ids: { id: string }) => unknown)({ id: 'f' }), (p) => p['data-testid'] === 'chat-panel-new-title'))[0]

  it('saves to an existing dashboard read again, the panel on top under a name of its own, at the version read', async () => {
    listRead.value = { data: { items: [summary('d1', 'Web', 'kind-a'), summary('x', 'Shared', '*'), summary('o', 'Other', 'kind-b')], total: 3, more: false }, isPending: false, isError: false, error: null }
    api.get.mockResolvedValue(envelope(existing))
    api.update.mockImplementation(async (_id: string, body: { dashboard: Dashboard }) => envelope({ ...body.dashboard, metadata: { ...body.dashboard.metadata, version: 8 } }))
    expect([frame().title, frame().zIndex]).toEqual(['chat title', 1400])
    expect(textsOf(byTestId('chat-panel-targets')).filter((s) => ['Web', 'Shared', 'Other'].includes(s))).toEqual(['Web'])
    expect(save().props.disabled).toBe(true)
    call(byTestId('chat-panel-target')[0], 'onPress')
    expect(textsOf(save())).toEqual(['chat save'])
    call(save(), 'onClick')
    expect(textsOf(save())).toEqual(['chat saving'])
    expect(frame().busy).toBe(true)
    await settle()
    expect(api.get.mock.calls).toEqual([['d1']])
    expect(api.update).toHaveBeenCalledTimes(1)
    const [id, body] = api.update.mock.calls[0]
    expect(id).toBe('d1')
    expect(Object.keys(body).sort()).toEqual(['dashboard', 'message'])
    expect(body.message).toBe('Panel saved from an AI chat graph')
    expect(body.dashboard.metadata).toEqual(existing.metadata)
    expect(body.dashboard.spec.time).toEqual(existing.spec.time)
    expect(body.dashboard.spec.panels['chat-2']).toEqual(savedPanel)
    expect(body.dashboard.spec.panels['chat-1']).toEqual({ kind: 'text' })
    expect(body.dashboard.spec.layout.items).toEqual([
      { panel: 'chat-2', x: 0, y: 0, w: 12, h: 8 }, { panel: 'cpu', x: 0, y: 8, w: 24, h: 4 }, { panel: 'chat-1', x: 0, y: 12, w: 24, h: 4 },
    ])
    expect(api.create).not.toHaveBeenCalled()
    expect(textsOf(byTestId('chat-panel-done'))).toEqual(['dashboards.explore.add.added {"title":"Web"}'])
    expect(byTestId('chat-panel-open')[0].props.to).toBe('/dashboards/d1')
    expect(invalidated).toHaveLength(1)
  })

  it('saves to a new private dashboard of the selected cluster over the graph\'s window', async () => {
    listRead.value = { data: { items: [], total: 0, more: false }, isPending: false, isError: false, error: null }
    api.create.mockImplementation(async (b: { dashboard: Dashboard }) => envelope({ ...b.dashboard, metadata: { ...b.dashboard.metadata, id: 'n1', version: 1 } }))
    call(elementsOf(draw(), (p) => Array.isArray(p.options))[0], 'onChange', 'new')
    call(newTitle(), 'onChange', { target: { value: 'ポッド CPU' } })
    call(save(), 'onClick')
    await settle()
    expect(api.create).toHaveBeenCalledTimes(1)
    const body = api.create.mock.calls[0][0]
    expect([body.visibility, body.message]).toEqual(['private', 'Panel saved from an AI chat graph'])
    expect(body.dashboard.metadata).toEqual({ name: 'cpu', title: 'ポッド CPU', scope: { cluster: 'kind-a' } })
    expect(body.dashboard.spec).toEqual({
      time: { from: 'now-6h', to: 'now' },
      panels: { 'chat-1': savedPanel },
      layout: { items: [{ panel: 'chat-1', x: 0, y: 0, w: 24, h: 8 }] },
    })
    expect([api.get.mock.calls.length, api.update.mock.calls.length]).toEqual([0, 0])
    expect(byTestId('chat-panel-open')[0].props.to).toBe('/dashboards/n1')
  })

  it('names a new dashboard whose title gives no name after the chat, and again once when the name is taken', async () => {
    listRead.value = { data: { items: [], total: 0, more: false }, isPending: false, isError: false, error: null }
    api.create.mockRejectedValueOnce(refused(409, 'Another dashboard of folder "" is named "chat"'))
    api.create.mockImplementationOnce(async (b: { dashboard: Dashboard }) => envelope({ ...b.dashboard, metadata: { ...b.dashboard.metadata, id: 'n2', version: 1 } }))
    call(elementsOf(draw(), (p) => Array.isArray(p.options))[0], 'onChange', 'new')
    call(newTitle(), 'onChange', { target: { value: 'ログ' } })
    call(save(), 'onClick')
    await settle()
    const names = api.create.mock.calls.map((c) => c[0].dashboard.metadata.name)
    expect(names[0]).toBe('chat')
    expect(names[1]).toMatch(/^chat-[0-9a-z]+$/)
  })

  it("says the service's reason for a version saved meanwhile (409), saves no more and keeps the window", async () => {
    listRead.value = { data: { items: [summary('d1', 'Web', 'kind-a')], total: 1, more: false }, isPending: false, isError: false, error: null }
    api.get.mockResolvedValue(envelope(existing))
    api.update.mockRejectedValueOnce(refused(409, 'The dashboard is at version 8, not 7: read it again'))
    call(byTestId('chat-panel-target')[0], 'onPress')
    call(save(), 'onClick')
    await settle()
    expect(api.get).toHaveBeenCalledTimes(1)
    expect(api.update).toHaveBeenCalledTimes(1)
    expect(api.create).not.toHaveBeenCalled()
    expect(textsOf(byTestId('chat-panel-failed'))).toEqual(['dashboards.explore.add.failed {"reason":"The dashboard is at version 8, not 7: read it again"}'])
    expect(byTestId('chat-panel-failed')[0].props.role).toBe('alert')
    expect(frame().busy).toBe(false)
    expect(save().props.disabled).toBe(false)
    expect(byTestId('chat-panel-done')).toHaveLength(0)
    expect(invalidated).toHaveLength(0)
  })
})

describe('what the button tells the floating chat', () => {
  it('is nothing: no page layer in the button, the panel or the window and save it opens', () => {
    for (const source of [buttonSource, panelSource, dialogSource, addSource]) {
      expect(source).not.toMatch(/useAIContext|aiContext/)
    }
  })
})

describe("the panel of a chat read that is no graph", () => {
  it('is drawn in the kind the read was, in the store the call named, and a graph stays a timeseries', () => {
    const table = chatPanelOf({ ...query, kind: 'table', unit: '' })
    expect(table.kind).toBe('table')
    expect(chatPanelOf({ ...query, store: 'loki', expr: '{a="b"}', kind: 'logs', unit: '' })).toMatchObject({ kind: 'logs', queries: [{ store: 'loki', expr: '{a="b"}' }] })
    expect(chatPanelOf({ ...query, store: 'tempo', expr: '{ status = error }', kind: 'table', unit: '' })).toMatchObject({ kind: 'table', queries: [{ store: 'tempo' }] })
    expect(chatPanelOf(query).kind).toBe('timeseries')
  })
})
