import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('react-router-dom', () => ({ Link: 'a', useNavigate: () => vi.fn() }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: { id: 'u1', permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write'] } }, isFetched: true }),
  useQueryClient: () => ({ invalidateQueries: vi.fn(), setQueryData: vi.fn() }),
}))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [] }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: [], known: true }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => vi.fn() }))
vi.mock('@/services/api', () => ({ api: { me: vi.fn() } }))
vi.mock('../api', () => ({ dashboardsApi: {} }))
vi.mock('./LayoutEditor', () => ({ default: () => null }))
vi.mock('./PanelEditor', () => ({ default: () => null }))
vi.mock('./VariablesEditor', () => ({ default: () => null }))
vi.mock('./SettingsEditor', () => ({ default: () => null }))
vi.mock('../ai/draft/DraftBox', () => ({ default: () => null }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useAIState: () => 'off' }))

import type { DashboardEnvelope } from '../model'
import DashboardEditor from './DashboardEditor'
import LayoutEditor from './LayoutEditor'
import PanelEditor from './PanelEditor'

// The editor's undo line and its draft in the tab (11-12): a change by the person and one the AI help made are one line
// that Undo and Redo walk, and a draft left by a reload comes back on the same version and on no other.

type El = { type: unknown; props: Record<string, unknown> }
const call = (el: El, handler: string, ...args: unknown[]) => (el.props[handler] as (...a: unknown[]) => unknown)(...args)

const envelope = (version = 3): DashboardEnvelope => ({
  dashboard: {
    apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
    metadata: { id: '00000000-0000-4000-8000-000000000051', name: 'nodes', title: 'Nodes', scope: { cluster: 'c1' }, version },
    spec: {
      time: { from: 'now-6h', to: 'now' },
      panels: { p1: { kind: 'timeseries', title: 'Memory', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] } },
      layout: { items: [{ panel: 'p1', x: 0, y: 0, w: 12, h: 8 }] },
    },
  },
  visibility: 'shared', owner_user_id: 'u1', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-03T00:00:00Z',
})

const store = new Map<string, string>()
const sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
beforeEach(() => {
  store.clear()
  vi.stubGlobal('window', { sessionStorage, addEventListener: () => undefined, removeEventListener: () => undefined })
})
afterEach(() => {
  fakeUnmount()
  vi.unstubAllGlobals()
})

const draw = (e = envelope()) => fakeRender(() => DashboardEditor({ envelope: e }))
const one = (tree: unknown, type: unknown) => elementsOf(tree, (_p, t) => t === type)[0] as El | undefined
const byId = (tree: unknown, id: string) => elementsOf(tree, (p) => p['data-testid'] === id)[0]
const width = (tree: unknown) => ((one(tree, LayoutEditor)!.props.layout as { items: { w: number }[] }).items[0].w)
const resize = (w: number) => ({ items: [{ panel: 'p1', x: 0, y: 0, w, h: 8 }] })
const panel = () => envelope().dashboard.spec.panels.p1

describe('the editor undo line', () => {
  it('undoes and redoes a layout change, and has nothing to undo before one', () => {
    expect(byId(draw(), 'editor-undo').props.disabled).toBe(true)
    call(one(draw(), LayoutEditor)!, 'onLayout', resize(6))
    expect(width(draw())).toBe(6)
    expect(byId(draw(), 'editor-undo').props.disabled).toBe(false)
    call(byId(draw(), 'editor-undo'), 'onClick')
    expect(width(draw())).toBe(12)
    expect(byId(draw(), 'editor-redo').props.disabled).toBe(false)
    call(byId(draw(), 'editor-redo'), 'onClick')
    expect(width(draw())).toBe(6)
  })

  it('walks a person\'s change and an AI help\'s apply as one line, newest first', () => {
    call(one(draw(), LayoutEditor)!, 'onLayout', resize(6))
    call(one(draw(), LayoutEditor)!, 'onEdit', 'p1')
    const editor = one(draw(), PanelEditor)!
    call(editor, 'onApply', { ...panel(), title: 'AI title' }, editor.props.place, { changes: [{ key: 'title', before: 'Memory', after: 'AI title' }], touched: [] })
    call(one(draw(), LayoutEditor)!, 'onLayout', resize(8))
    const titleOf = (tree: unknown) => ((one(tree, LayoutEditor)!.props.panels as Record<string, { title: string }>).p1.title)
    expect([width(draw()), titleOf(draw())]).toEqual([8, 'AI title'])
    call(byId(draw(), 'editor-undo'), 'onClick')
    expect([width(draw()), titleOf(draw())]).toEqual([6, 'AI title'])
    expect(byId(draw(), 'editor-undo').props['data-by']).toBe('ai')
    call(byId(draw(), 'editor-undo'), 'onClick')
    expect([width(draw()), titleOf(draw())]).toEqual([6, 'Memory'])
    call(byId(draw(), 'editor-undo'), 'onClick')
    expect(width(draw())).toBe(12)
    expect(byId(draw(), 'editor-undo').props.disabled).toBe(true)
  })

  it('drops what could be redone once a new change is made', () => {
    call(one(draw(), LayoutEditor)!, 'onLayout', resize(6))
    call(byId(draw(), 'editor-undo'), 'onClick')
    call(one(draw(), LayoutEditor)!, 'onLayout', resize(4))
    expect(byId(draw(), 'editor-redo').props.disabled).toBe(true)
  })
})

describe('the draft kept in the tab', () => {
  it('comes back after a reload on the same version, says so, and leaves the saved version one press away', () => {
    call(one(draw(), LayoutEditor)!, 'onLayout', resize(6))
    draw()
    expect(store.size).toBe(1)
    fakeUnmount()
    const again = draw()
    expect(width(again)).toBe(6)
    expect(byId(again, 'editor-restored')).toBeDefined()
    call(byId(again, 'editor-restored-discard'), 'onClick')
    const after = draw()
    expect(width(after)).toBe(12)
    expect(byId(after, 'editor-restored')).toBeUndefined()
    expect(store.size).toBe(0)
  })

  it('is not offered on another version of the dashboard, and an untouched editor keeps none', () => {
    draw()
    expect(store.size).toBe(0)
    call(one(draw(), LayoutEditor)!, 'onLayout', resize(6))
    fakeUnmount()
    expect(width(draw(envelope(4)))).toBe(12)
  })

  it('is dropped when the change is undone back to the saved document', () => {
    call(one(draw(), LayoutEditor)!, 'onLayout', resize(6))
    draw()
    expect(store.size).toBe(1)
    call(byId(draw(), 'editor-undo'), 'onClick')
    draw()
    expect(store.size).toBe(0)
  })
})
