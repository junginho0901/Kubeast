import { afterEach, describe, expect, it, vi } from 'vitest'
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
import { SaveAiChanges } from '../ai/AssistParts'
import DashboardEditor from './DashboardEditor'
import LayoutEditor from './LayoutEditor'
import PanelEditor from './PanelEditor'

// What the AI help changed in a panel is kept past the panel editor's Apply and shown in the Save dialog (K3, E-1): the
// editor takes what Apply hands over (`carry`) and puts the table in the dialog (`SaveAiChanges`). Each of the two is
// held here; the pieces have their own tests (useAiChanged, AssistParts, panelEditorFlow's Apply).

type El = { type: unknown; props: Record<string, unknown> }
const call = (el: El, handler: string, ...args: unknown[]) => (el.props[handler] as (...a: unknown[]) => unknown)(...args)

const envelope: DashboardEnvelope = {
  dashboard: {
    apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
    metadata: { id: '00000000-0000-4000-8000-000000000051', name: 'nodes', title: 'Nodes', scope: { cluster: 'c1' }, version: 3 },
    spec: {
      time: { from: 'now-6h', to: 'now' },
      panels: { p1: { kind: 'timeseries', title: 'Memory', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] } },
      layout: { items: [{ panel: 'p1', x: 0, y: 0, w: 12, h: 8 }] },
    },
  },
  visibility: 'shared', owner_user_id: 'u1', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-03T00:00:00Z',
}

const draw = () => fakeRender(() => DashboardEditor({ envelope }))
const one = (tree: unknown, type: unknown) => elementsOf(tree, (_p, t) => t === type)[0] as El | undefined
afterEach(() => fakeUnmount())

describe("the dashboard editor's Save dialog", () => {
  it('lists what the AI help changed in a panel the person applied, with the fields and their before and after', () => {
    call(one(draw(), LayoutEditor)!, 'onEdit', 'p1')
    const editor = one(draw(), PanelEditor)!
    const panel = (envelope.dashboard.spec.panels as Record<string, unknown>).p1
    call(editor, 'onApply', { ...(panel as object), title: 'Memory' }, editor.props.place, {
      changes: [{ key: 'unit', before: 'none', after: 'bytes' }], touched: [],
    })
    const tree = draw()
    expect(one(tree, PanelEditor)).toBeUndefined()
    const save = elementsOf(tree, (p) => p['data-testid'] === 'editor-save')[0]
    call(save, 'onClick')
    const shown = one(draw(), SaveAiChanges)
    expect(shown).toBeDefined()
    expect(shown!.props.byPanel).toEqual({ p1: { title: 'Memory', changes: [{ key: 'unit', before: 'none', after: 'bytes' }] } })
  })

  it('has no AI table in the dialog for an Apply that carried no AI change', () => {
    call(one(draw(), LayoutEditor)!, 'onEdit', 'p1')
    const editor = one(draw(), PanelEditor)!
    call(editor, 'onApply', (envelope.dashboard.spec.panels as Record<string, unknown>).p1, editor.props.place, { changes: [], touched: [] })
    call(elementsOf(draw(), (p) => p['data-testid'] === 'editor-save')[0], 'onClick')
    expect(one(draw(), SaveAiChanges)!.props.byPanel).toEqual({})
  })
})
