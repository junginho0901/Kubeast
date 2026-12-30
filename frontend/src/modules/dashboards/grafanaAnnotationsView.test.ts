import { afterEach, describe, expect, it, vi } from 'vitest'

// The view page with a dashboard that keeps one Grafana annotation, read by the real useGrafanaAnnotations: what it reads
// reaches the time series panel and the notes bar, its switch takes it away, and a read that fails leaves the panel and
// is said beside the switch. The page runs in react-dom with a few DOM parts (renderTest.ts); the panel and the notes bar
// are stood in by recorders of what they are given.

type Mark = { text: string }
const seen = vi.hoisted(() => ({ range: vi.fn(), expr: '', panel: undefined as Mark[] | undefined, notes: undefined as Mark[] | undefined }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string, opts?: { reason?: string }) => (opts?.reason ? `${key}: ${opts.reason}` : key) }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./PanelFrame', async (importActual) => {
  const { createElement } = await import('react')
  return {
    ...(await importActual<Record<string, unknown>>()),
    default: ({ name, actions }: { name: string; actions?: { annotations?: Mark[] } }) => {
      seen.panel = actions?.annotations
      return createElement('div', { 'data-testid': 'panel-stub' }, name)
    },
  }
})
vi.mock('./NotesBar', () => ({ default: ({ marks }: { marks?: Mark[] }) => { seen.notes = marks; return null } }))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  const sources = obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true })
  return { useObsSources: () => sources }
})
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: () => null }))
vi.mock('./VariablesBar', () => ({ default: () => null }))
vi.mock('./ViewMenu', () => ({ default: () => null }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { children?: unknown }) => props.children ?? null }))
vi.mock('./ExportDialog', () => ({ default: () => null }))
vi.mock('./AlertLaneStrip', () => ({ default: () => null }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: [], known: true }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => null, permissions: {} }) }))
vi.mock('./api', () => ({
  dashboardsApi: { get: async () => ({ dashboard: dashboard(), visibility: 'shared', owner_user_id: 'u', created_at: '', updated_at: '' }) },
  queryApi: new Proxy({}, { get: (_, name) => (name === 'range' ? seen.range : () => new Promise(() => {})) }),
  QUERY_BASE: '/obs',
}))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ email: 'a@b.c' }) }, isForbiddenError: () => false }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => 'off' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

function dashboard() {
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: 'kind-a' } },
    spec: {
      time: { from: 'now-1h', to: 'now' }, refresh: '', variables: [],
      annotations: [{ name: 'Rollouts', store: 'prometheus', expr: seen.expr, enable: true }],
      panels: { p: { kind: 'timeseries', title: 'P', queries: [{ refId: 'A', expr: 'up' }] } },
      layout: { items: [{ panel: 'p', x: 0, y: 0, w: 12, h: 6 }] },
    },
  }
}

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import type { FakeNode } from '@/testing/renderTest'
import { mount, type Mounted } from './renderTest'
import DashboardViewPage from './DashboardViewPage'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.range.mockReset()
  seen.panel = undefined
  seen.notes = undefined
})

// each test asks another expression, so that no range held from the test before answers it
async function view(expr: string) {
  seen.expr = expr
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: ['/dashboards/d-1'] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
  await mounted.settle()
  return mounted
}
const answered = () => seen.range.mockImplementation(async (_cluster: string, _expr: string, _from: number, end: number) => ({ available: true, results: [{ metric: { job: 'api' }, points: [{ t: end - 600, v: 1 }] }] }))
const texts = (marks: Mark[] | undefined) => (marks ?? []).map((m) => m.text)
const switchButton = (m: Mounted): FakeNode | null => m.findAll((n) => n.nodeName === 'BUTTON' && !!m.find('grafana-annotation')?.childNodes.includes(n))[0] ?? null

describe('a Grafana annotation on the view page', () => {
  it('reaches the time series panel and the notes bar, and has a switch', async () => {
    answered()
    const m = await view('rollouts_drawn')
    expect(seen.range).toHaveBeenCalled()
    expect(texts(seen.panel)).toEqual([expect.stringContaining('Rollouts')])
    expect(texts(seen.notes)).toEqual([expect.stringContaining('Rollouts')])
    expect(m.find('grafana-annotation')?.textContent).toContain('Rollouts')
  })

  it('leaves them when it is switched off', async () => {
    answered()
    const m = await view('rollouts_switched')
    expect(texts(seen.panel)).toHaveLength(1)
    await m.click(switchButton(m))
    await m.settle()
    expect(texts(seen.panel)).toEqual([])
    expect(texts(seen.notes)).toEqual([])
    expect(m.find('grafana-annotation')).not.toBeNull()
  })

  it('leaves the panel as it is when its read fails, and says why beside the switch', async () => {
    seen.range.mockRejectedValue(Object.assign(new Error('Request failed with status code 500'), { response: { status: 500, data: { detail: 'reason here' } } }))
    const m = await view('rollouts_failed')
    expect(m.find('panel-stub')).not.toBeNull()
    expect(texts(seen.panel)).toEqual([])
    expect(m.find('grafana-annotation-note')?.textContent).toContain('reason here')
  })
})
