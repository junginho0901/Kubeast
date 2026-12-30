import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const writes = vi.hoisted(() => ({ validate: vi.fn(async () => ({ valid: true })), update: vi.fn() }))
vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('react-router-dom', () => ({ Link: 'a', useNavigate: () => vi.fn() }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: { id: 'u1', permissions_matrix: { c1: ['resource.dashboard.read', 'resource.dashboard.write'] } }, isFetched: true }),
  useQueryClient: () => ({ invalidateQueries: vi.fn(), setQueryData: vi.fn(), removeQueries: vi.fn() }),
}))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [] }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: [], known: true }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => vi.fn() }))
vi.mock('@/services/api', () => ({ api: { me: vi.fn() } }))
vi.mock('../api', () => ({ dashboardsApi: writes }))
vi.mock('./LayoutEditor', () => ({ default: () => null }))
vi.mock('./PanelEditor', () => ({ default: () => null }))
vi.mock('./VariablesEditor', () => ({ default: () => null }))
vi.mock('./SettingsEditor', () => ({ default: () => null }))
vi.mock('../ai/draft/DraftBox', () => ({ default: () => null }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useAIState: () => 'off' }))

import type { DashboardEnvelope } from '../model'
import DashboardEditor from './DashboardEditor'
import SettingsEditor from './SettingsEditor'
import VariablesEditor from './VariablesEditor'

// A variable renamed in the variables tab: the editor carries the annotations the tab rewrote into the document it saves,
// and into the settings form, so that a setting changed afterwards does not write the old name back.

type El = { type: unknown; props: Record<string, unknown> }
const call = (el: El, handler: string, ...args: unknown[]) => (el.props[handler] as (...a: unknown[]) => unknown)(...args)

const annotation = (expr: string) => ({ name: 'Deploys', store: 'prometheus' as const, expr, enable: true })
const envelope: DashboardEnvelope = {
  dashboard: {
    apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard',
    metadata: { id: '00000000-0000-4000-8000-000000000051', name: 'nodes', title: 'Nodes', scope: { cluster: 'c1' }, version: 3 },
    spec: {
      time: { from: 'now-6h', to: 'now' }, panels: {}, layout: { items: [] },
      variables: [{ name: 'env', kind: 'custom' }],
      annotations: [annotation('up{env="$env"}')],
    },
  },
  visibility: 'shared', owner_user_id: 'u1', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-03T00:00:00Z',
}

beforeEach(() => {
  writes.update.mockResolvedValue(envelope)
  vi.stubGlobal('window', { sessionStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }, addEventListener: () => undefined, removeEventListener: () => undefined })
})
afterEach(() => {
  fakeUnmount()
  vi.unstubAllGlobals()
})

const draw = () => fakeRender(() => DashboardEditor({ envelope }))
const one = (type: unknown) => elementsOf(draw(), (_p, t) => t === type)[0] as El
const byId = (id: string) => elementsOf(draw(), (p) => p['data-testid'] === id)[0] as El
const openTab = (tab: string) => call(elementsOf(draw(), (p) => 'onValueChange' in p)[0] as El, 'onValueChange', tab)

describe('a variable renamed in the variables tab', () => {
  it('saves the annotation with the new name, after a setting is changed too', async () => {
    openTab('variables')
    call(one(VariablesEditor), 'onChange', [{ name: 'stage', kind: 'custom' }], { annotations: [annotation('up{env="$stage"}')] })
    openTab('settings')
    call(one(SettingsEditor), 'onChange', { title: 'Nodes by stage' })
    call(byId('editor-save'), 'onClick')
    call(byId('editor-save-confirm'), 'onClick')
    await vi.waitFor(() => expect(writes.update).toHaveBeenCalled())
    const sent = writes.update.mock.calls[0][1].dashboard
    expect(sent.spec.variables).toEqual([{ name: 'stage', kind: 'custom' }])
    expect(sent.spec.annotations.map((a: { expr: string }) => a.expr)).toEqual(['up{env="$stage"}'])
  })
})
