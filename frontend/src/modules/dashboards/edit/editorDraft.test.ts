import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const FULL = { id: 'u1', permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write', 'ai.tool.dashboards_create'] } }
const ai = vi.hoisted(() => ({ state: 'on' as string, modules: ['dashboards'] as string[], me: null as unknown, confirm: vi.fn(async (..._a: unknown[]) => true) }))

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('react-router-dom', () => ({ Link: 'a', useNavigate: () => vi.fn() }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({
    data: ai.me,
    isFetched: true,
  }),
  useQueryClient: () => ({ invalidateQueries: vi.fn(), setQueryData: vi.fn(), getQueriesData: () => [] }),
}))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [] }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useAIState: () => ai.state }))
vi.mock('@/services/clusterRef', () => ({ getCurrentClusterID: () => 'c1' }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: ai.modules, known: true }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => ai.confirm }))
vi.mock('@/services/api', () => ({ api: { me: vi.fn() } }))
vi.mock('../api', () => ({ dashboardsApi: { temporaryLimits: vi.fn() } }))
vi.mock('./LayoutEditor', () => ({ default: () => null }))
vi.mock('./PanelEditor', () => ({ default: () => null }))
vi.mock('./VariablesEditor', () => ({ default: () => null }))
vi.mock('./SettingsEditor', () => ({ default: () => null }))
vi.mock('../ai/draft/DraftBox', () => ({ default: () => null }))

import { Field } from '@/components/ui/Field'
import { Tabs } from '@/components/ui/Tabs'
import type { DashboardEnvelope } from '../model'
import DraftBox from '../ai/draft/DraftBox'
import DashboardEditor from './DashboardEditor'
import LayoutEditor from './LayoutEditor'

// The new-dashboard screen's AI box in the editor: drawn above the tabs while the dashboard has no panel, "put into the
// editor" is one AI change (one Undo), and the Save dialog says where the document came from and keeps the card in the
// version's message. Nothing here saves.

type El = { type: unknown; props: Record<string, unknown> }
const call = (el: El, handler: string, ...args: unknown[]) => (el.props[handler] as (...a: unknown[]) => unknown)(...args)
const store = new Map<string, string>()
const sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
beforeEach(() => {
  store.clear()
  ai.state = 'on'
  ai.modules = ['dashboards']
  ai.me = FULL
  ai.confirm.mockClear()
  vi.stubGlobal('window', { sessionStorage, addEventListener: () => undefined, removeEventListener: () => undefined })
})
afterEach(() => {
  fakeUnmount()
  vi.unstubAllGlobals()
})

const draw = () => fakeRender(() => DashboardEditor({ envelope: null }))
const byId = (tree: unknown, id: string) => elementsOf(tree, (p) => p['data-testid'] === id)[0] as El | undefined
const one = (tree: unknown, type: unknown) => elementsOf(tree, (_p, t) => t === type)[0] as El | undefined
// ui/Tabs draws its buttons from a list, and ui/Field draws its input from a function
const openLayout = (tree: unknown) => call(one(tree, Tabs)!, 'onValueChange', 'layout')
const messageBox = (tree: unknown) => byId((one(tree, Field)!.props.children as (ids: object) => unknown)({ id: 'f' }), 'editor-message')!
const order = (tree: unknown) => elementsOf(tree, () => true)

const drafted: DashboardEnvelope = {
  dashboard: {
    apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
    metadata: { name: 'nodes', title: 'Nodes', scope: { cluster: 'c1' } },
    spec: {
      time: { from: 'now-6h', to: 'now' },
      panels: { a: { kind: 'stat', title: 'A', queries: [] }, b: { kind: 'stat', title: 'B', queries: [] } },
      layout: { items: [{ panel: 'a', x: 0, y: 0, w: 12, h: 4 }, { panel: 'b', x: 12, y: 0, w: 12, h: 4 }] },
    },
  },
  visibility: 'private', owner_user_id: '', created_at: '2026-12-13T00:00:00Z', updated_at: '2026-12-13T00:00:00Z',
}

describe('the start buttons of a new dashboard with no panel', () => {
  it('are the two ways Templates and Grafana JSON on the layout tab of a new dashboard', () => {
    openLayout(draw())
    const tree = draw()
    expect(byId(tree, 'editor-start-templates')).toBeDefined()
    expect(byId(tree, 'editor-start-import')).toBeDefined()
  })

  it('are not there for a person who may not change dashboards (a grant limited to namespaces)', () => {
    ai.me = { ...FULL, cluster_namespaces: { c1: ['prod'] } }
    openLayout(draw())
    expect(byId(draw(), 'editor-start')).toBeUndefined()
  })

  it('are not there for a dashboard that is stored', () => {
    const tree = fakeRender(() => DashboardEditor({ envelope: { ...drafted, dashboard: { ...drafted.dashboard, spec: { ...drafted.dashboard.spec, panels: {}, layout: { items: [] } } } } }))
    expect(byId(tree, 'editor-start')).toBeUndefined()
  })

  it('are not there once the new dashboard has a panel', () => {
    call(one(draw(), DraftBox)!, 'onUse', drafted, '00000000-e2e-draft-0001', {})
    expect(byId(draw(), 'editor-start')).toBeUndefined()
  })
})

describe('the AI box on a new dashboard', () => {
  it('is drawn above the tabs', () => {
    const tree = draw()
    const all = order(tree)
    const box = one(tree, DraftBox)
    const tabs = one(tree, Tabs)
    expect(box).toBeDefined()
    expect(all.indexOf(box!)).toBeLessThan(all.indexOf(tabs!))
  })

  it.each([['AI off', 'off', ['dashboards']], ['the module off', 'on', []]])('is not drawn with %s', (_n, state, modules) => {
    ai.state = state
    ai.modules = modules
    expect(one(draw(), DraftBox)).toBeUndefined()
  })

  it('puts the draft in as one AI change, which one Undo takes out and the box comes back', () => {
    call(one(draw(), DraftBox)!, 'onUse', drafted, '00000000-e2e-draft-0001', {})
    const tree = draw()
    expect(one(tree, Tabs)!.props.value).toBe('layout')
    expect(Object.keys(one(tree, LayoutEditor)!.props.panels as object)).toEqual(['a', 'b'])
    expect(byId(tree, 'editor-undo')!.props['data-by']).toBe('ai')
    // the box stays, to change what is there
    expect(one(tree, DraftBox)!.props.fix).toBe(true)
    expect(byId(tree, 'ai-draft-loaded')).toBeDefined()
    call(byId(tree, 'editor-undo')!, 'onClick')
    const back = draw()
    expect(one(back, DraftBox)!.props.fix).toBe(false)
    expect(byId(back, 'ai-draft-loaded')).toBeUndefined()
  })

  it('says in the Save dialog where the document came from and fills the message once', () => {
    call(one(draw(), DraftBox)!, 'onUse', drafted, '00000000-e2e-draft-0001', {})
    call(byId(draw(), 'editor-save')!, 'onClick')
    const tree = draw()
    expect(byId(tree, 'save-ai-draft')).toBeDefined()
    expect(messageBox(tree).props.value).toBe('dashboards.ai.draft.saveMessage')
  })

  it('keeps the card id in the tab draft and a restored tab draft still names it in the Save dialog', () => {
    call(one(draw(), DraftBox)!, 'onUse', drafted, '00000000-e2e-draft-0001', {})
    draw()
    const kept = [...store.entries()].filter(([k]) => k.startsWith('kubeast.dashboards.draft.'))
    expect(kept).toHaveLength(1)
    expect(JSON.parse(kept[0][1]).ai).toBe('00000000-e2e-draft-0001')

    // the page came back from a reload: a new editor reads that draft and has the card in its Save dialog
    fakeUnmount()
    call(byId(draw(), 'editor-save')!, 'onClick')
    const dialog = draw()
    expect(byId(dialog, 'save-ai-draft')).toBeDefined()
    expect(messageBox(dialog).props.value).toBe('dashboards.ai.draft.saveMessage')
  })

  it('a tab draft with no card id gives no AI line in the Save dialog', () => {
    store.set('kubeast.dashboards.draft.new', JSON.stringify({ v: 1, base: 0, doc: drafted.dashboard, visibility: 'private' }))
    call(byId(draw(), 'editor-save')!, 'onClick')
    expect(byId(draw(), 'save-ai-draft')).toBeUndefined()
  })
})

describe('a change of a dashboard that has panels', () => {
  const put = (tree: unknown, draft: DashboardEnvelope, card: object) => call(one(tree, DraftBox)!, 'onUse', draft, '00000000-e2e-draft-0002', card)
  const fewer: DashboardEnvelope = { ...drafted, dashboard: { ...drafted.dashboard, spec: { ...drafted.dashboard.spec, panels: { a: drafted.dashboard.spec.panels.a }, layout: { items: [drafted.dashboard.spec.layout.items![0]] } } } }
  const stored = () => fakeRender(() => DashboardEditor({ envelope: drafted }))
  const may = (tree: unknown, card: object) => call(one(tree, DraftBox)!, 'mayUse', card) as Promise<boolean>

  it('goes in as one AI change that one Undo takes out, and the Save dialog then names no card', () => {
    const before = one(stored(), DraftBox)!.props.doc
    put(stored(), fewer, { origin: before })
    openLayout(stored())
    let tree = stored()
    expect(Object.keys(one(tree, LayoutEditor)!.props.panels as object)).toEqual(['a'])
    call(byId(tree, 'editor-undo')!, 'onClick')
    tree = stored()
    expect(Object.keys(one(tree, LayoutEditor)!.props.panels as object)).toEqual(['a', 'b'])
    expect(byId(tree, 'ai-draft-loaded')).toBeUndefined()
    call(byId(tree, 'editor-save')!, 'onClick')
    expect(byId(stored(), 'save-ai-draft')).toBeUndefined()
  })

  it('asks before writing over a change made since the request, and only then', async () => {
    const since = one(stored(), DraftBox)!.props.doc as DashboardEnvelope['dashboard']
    const card = { since, origin: since, envelope: fewer }
    await expect(may(stored(), card)).resolves.toBe(true)
    expect(ai.confirm).not.toHaveBeenCalled()
    ai.confirm.mockResolvedValueOnce(false)
    await expect(may(stored(), { ...card, since: { ...since, spec: { ...since.spec, panels: {} } } })).resolves.toBe(false)
    expect(ai.confirm).toHaveBeenCalledTimes(1)
  })

  it('is not offered on a dashboard of another cluster', () => {
    const other = { ...drafted, dashboard: { ...drafted.dashboard, metadata: { ...drafted.dashboard.metadata, scope: { cluster: 'c2' } } } }
    expect(one(fakeRender(() => DashboardEditor({ envelope: other })), DraftBox)).toBeUndefined()
  })
})

describe('what an editor keeps of the card a document came from', () => {
  const put = (tree: unknown, id: string, draft: DashboardEnvelope, card: object = {}) => call(one(tree, DraftBox)!, 'onUse', draft, id, card)
  const named = (title: string): DashboardEnvelope => ({ ...drafted, dashboard: { ...drafted.dashboard, metadata: { ...drafted.dashboard.metadata, title } } })
  const lineAndMessage = () => {
    call(byId(draw(), 'editor-save')!, 'onClick')
    const tree = draw()
    return [byId(tree, 'save-ai-draft') !== undefined, messageBox(tree).props.value]
  }

  it('brings the line back after a Redo', () => {
    put(draw(), '00000000-e2e-draft-0001', drafted)
    call(byId(draw(), 'editor-undo')!, 'onClick')
    call(byId(draw(), 'editor-redo')!, 'onClick')
    expect(lineAndMessage()[0]).toBe(true)
  })

  it('names the first card once the second is undone', () => {
    put(draw(), 'aaaaaaaa-first', drafted)
    put(draw(), 'bbbbbbbb-second', named('Nodes two'))
    call(byId(draw(), 'editor-undo')!, 'onClick')
    draw()
    const kept = [...store.entries()].find(([k]) => k.startsWith('kubeast.dashboards.draft.'))!
    expect(JSON.parse(kept[1]).ai).toBe('aaaaaaaa-first')
  })

  it('takes the title a change made, against the document it was asked of', () => {
    const stored = () => fakeRender(() => DashboardEditor({ envelope: drafted }))
    const before = one(stored(), DraftBox)!.props.doc as DashboardEnvelope['dashboard']
    put(stored(), '00000000-e2e-draft-0003', named('Renamed'), { origin: before, since: before })
    expect((one(stored(), DraftBox)!.props.doc as DashboardEnvelope['dashboard']).metadata.title).toBe('Renamed')
  })

  it('offers no change of a locked dashboard', () => {
    const locked = { ...drafted, dashboard: { ...drafted.dashboard, spec: { ...drafted.dashboard.spec, ext: { editable: false } } } }
    expect(one(fakeRender(() => DashboardEditor({ envelope: locked })), DraftBox)).toBeUndefined()
  })

  it('asks before a draft made from no document writes over what was put into the new one, and not over a title alone', async () => {
    const since = one(draw(), DraftBox)!.props.doc as DashboardEnvelope['dashboard']
    const typed = { ...since, spec: { ...since.spec, variables: [{ name: 'env', kind: 'custom' as const, options: [] }] } }
    const may = (doc: DashboardEnvelope['dashboard']) => {
      fakeUnmount()
      store.set('kubeast.dashboards.draft.new', JSON.stringify({ v: 1, base: 0, doc, visibility: 'private', owner: 'u1' }))
      return call(one(draw(), DraftBox)!, 'mayUse', { since: doc, envelope: drafted }) as Promise<boolean>
    }
    await may({ ...since, metadata: { ...since.metadata, title: 'Mine' } })
    expect(ai.confirm).not.toHaveBeenCalled()
    await may(typed)
    expect(ai.confirm).toHaveBeenCalledTimes(1)
  })

  it('keeps naming the card after the person changes the document further', () => {
    put(draw(), 'cccccccc-third', drafted)
    openLayout(draw())
    const layout = one(draw(), LayoutEditor)!
    call(layout, 'onLayout', { items: [...drafted.dashboard.spec.layout.items!].reverse() })
    expect(lineAndMessage()[0]).toBe(true)
  })

  it('asks before a draft made from no document takes the place of a stored one\'s', async () => {
    // a stored dashboard holding nothing a new one does not
    const blank = one(draw(), DraftBox)!.props.doc as DashboardEnvelope['dashboard']
    fakeUnmount()
    store.clear()
    const empty = { ...drafted, dashboard: { ...blank, metadata: drafted.dashboard.metadata } }
    const stored = () => fakeRender(() => DashboardEditor({ envelope: empty }))
    const since = one(stored(), DraftBox)!.props.doc as DashboardEnvelope['dashboard']
    await (call(one(stored(), DraftBox)!, 'mayUse', { since, envelope: drafted }) as Promise<boolean>)
    expect(ai.confirm).toHaveBeenCalledTimes(1)
  })
})
