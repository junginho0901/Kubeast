import { afterEach, describe, expect, it, vi } from 'vitest'

// What the view page hands the AI bar, on the real page (the fake DOM of renderTest.ts): the dashboard's time zone, the variables a
// change of one moves, and whether their lists are being read.

const seen = vi.hoisted(() => ({ input: null as null | { timeZone?: string; loading?: boolean; moves?: (name: string) => string[] } }))
const labels = vi.hoisted(() => {
  let answer: (v: unknown) => void = () => {}
  return { read: new Promise((r) => { answer = r }), answer: (v: unknown) => answer(v) }
})
const post = vi.hoisted(() => vi.fn())
const on = vi.hoisted(() => ({ modules: [] as string[], grants: [] as string[] }))

vi.mock('./ViewActionsBar', () => ({ default: (props: { input: NonNullable<typeof seen.input> }) => { seen.input = props.input; return null } }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./../strings', () => ({}))
vi.mock('./../screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./../usePanelResult', () => ({ usePanelResult: () => ({ result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, loading: false, refreshing: false, unavailable: false }) }))
vi.mock('./../WhyEmpty', () => ({ default: () => null }))
vi.mock('./../useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./../useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('./../exemplars', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useExemplars: () => null }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: '', features: undefined, prometheus: undefined, can: () => true }) }
})
vi.mock('./../VariablesBar', () => ({ default: () => null }))
vi.mock('./../RefreshControls', () => ({ default: () => null }))
vi.mock('./../TimeRangePicker', () => ({ default: () => null }))
vi.mock('./../ViewMenu', () => ({ default: () => null }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { children?: unknown }) => props.children ?? null }))
vi.mock('./../ExportDialog', () => ({ default: () => null }))
vi.mock('./../AlertLaneStrip', () => ({ default: () => null }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: on.modules, known: true }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => true, permissions: {} }) }))
vi.mock('./../api', () => ({
  dashboardsApi: { get: async () => ({ dashboard: dashboard(), visibility: 'shared', owner_user_id: 'u', created_at: '', updated_at: '' }) },
  queryApi: new Proxy({}, { get: (_t, name) => (name === 'labels' ? () => labels.read : () => new Promise(() => {})) }),
  QUERY_BASE: '/obs',
}))
vi.mock('@/services/api', () => ({
  api: { me: async () => ({ email: 'a@b.c', permissions_matrix: { 'kind-a': ['ai.tool.dashboards_assist', 'resource.dashboard.read', 'resource.dashboard.write', ...on.grants] } }) },
}))
vi.mock('@/services/api/client', () => ({ FORBIDDEN_EVENT: 'api:forbidden', LIST_STATUS_EVENT: 'api:list-status', READ_ANSWERED_EVENT: 'api:read-answered', client: { post } }))
vi.mock('@/utils/uiLang', () => ({ uiLang: () => 'en' }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => 'on' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

function dashboard() {
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: 'kind-a' } },
    spec: {
      time: { from: 'now-1h', to: 'now' }, refresh: '', timezone: 'Asia/Kathmandu',
      variables: [
        { name: 'env', kind: 'custom', options: [{ text: 'prod', value: 'prod' }, { text: 'dev', value: 'dev' }], current: { text: 'prod', value: 'prod' } },
        { name: 'pod', kind: 'query', store: 'prometheus', query: { fn: 'label_values', label: 'pod', expr: 'up{env="$env"}' } },
      ],
      panels: { h: { kind: 'stat', title: 'H', queries: [{ refId: 'A', expr: 'up' }] } },
      layout: { items: [{ panel: 'h', x: 0, y: 0, w: 6, h: 6 }] },
    },
  }
}

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mount, type Mounted } from '../renderTest'
import DashboardViewPage from '../DashboardViewPage'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

describe('what the view page hands the AI bar', () => {
  it('is the dashboard\'s zone, what a change moves, and that the lists are being read until they are', async () => {
    mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: ['/dashboards/d-1'] }, createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
    for (let i = 0; i < 40 && !seen.input; i++) await mounted.settle()
    expect(seen.input?.loading).toBe(true)
    labels.answer({ values: ['a'] })
    for (let i = 0; i < 40 && seen.input?.loading; i++) await mounted.settle()
    expect(seen.input?.loading).toBe(false)
    expect(seen.input?.timeZone).toBe('Asia/Kathmandu')
    expect(seen.input?.moves?.('env')).toEqual(['pod'])
  })
})
