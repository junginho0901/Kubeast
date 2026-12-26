import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The picture of an AI draft against the dashboard its save makes, with the real frame, menu, bodies and query cache.
const net = vi.hoisted(() => ({ calls: [] as string[], answer: null as null | ((path: string, params: Record<string, unknown>) => unknown) }))

vi.mock('./screenHooks', async (original) => ({
  ...(await original<typeof import('./screenHooks')>()),
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('@/services/api/client', async (original) => {
  const real = await original<typeof import('@/services/api/client')>()
  const get = async (path: string, config?: { params?: Record<string, unknown> }) => {
    const params = config?.params ?? {}
    net.calls.push(`${path} ${params.query ?? params.label ?? params.q ?? ''}`.trim())
    const out = net.answer?.(path, params)
    return { data: out ?? {} }
  }
  return { ...real, client: { ...real.client, get } }
})
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  return { useObsSources: () => obsSourcesOf({ cluster: 'kind-a', features: { prometheus: { enabled: true }, logSearch: { enabled: true, logql: true } } as never, prometheus: { available: true } as never, permissionsReady: true, can: () => true }) }
})
vi.mock('@/services/api', async (original) => ({ ...(await original<Record<string, unknown>>()), api: { me: async () => ({ id: 'u1', email: 'a@b.c', permissions_matrix: { '*': ['*'] } }) } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }), useClusterSettled: () => true }))
vi.mock('./useProbeStoresOff', () => ({ useProbeStoresOff: () => ({ logs: false, traces: false }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => 'on' }))

import { createElement } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'

import { mount, type Mounted } from './renderTest'
import { appQueryClient } from '@/services/refusedDown'
import { PageContextProvider } from '@/components/PageContextProvider'
import DraftPreviewPane from './ai/draft/draftPreviewPane'
import { DashboardView } from './DashboardViewPage'
import en from './locales/en.json'
import type { DashboardEnvelope } from './model'
import { useShownZone } from './zoneTime'

const i18n = i18next.createInstance()
beforeEach(async () => {
  if (!i18n.isInitialized) await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  net.calls.length = 0
})
let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null })

const draft = (spec: Record<string, unknown>, title = 'Pods') => ({
  visibility: 'private', owner_user_id: '', created_at: '', updated_at: '',
  dashboard: { apiVersion: 'kubeast.io/dashboards/v1alpha1', kind: 'Dashboard', metadata: { id: '', version: 0, name: 'pods', title, scope: { cluster: 'kind-a' } }, spec: { time: { from: 'now-1h', to: 'now' }, ...spec } },
}) as unknown as DashboardEnvelope
const saved = (e: DashboardEnvelope) => ({ ...e, dashboard: { ...e.dashboard, metadata: { ...e.dashboard.metadata, id: 'saved-1', version: 1 } } }) as DashboardEnvelope

const tree = (client: ReturnType<typeof appQueryClient>, el: ReturnType<typeof createElement>) =>
  createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client }, createElement(MemoryRouter, { initialEntries: ['/dashboards/new?tab=panels'] }, createElement(PageContextProvider, null, el))))
const stat = (title: string, expr: string, x = 0, over: Record<string, unknown> = {}) => ({ panel: { kind: 'stat', title, queries: [{ refId: 'A', store: 'prometheus', expr }], ...over }, item: { x, y: 0, w: 12, h: 4 } })
const board = (ps: Record<string, ReturnType<typeof stat>>, more: Record<string, unknown> = {}) => ({ panels: Object.fromEntries(Object.entries(ps).map(([k, p]) => [k, p.panel])), layout: { items: Object.entries(ps).map(([k, p]) => ({ panel: k, ...p.item })) }, ...more })

// the new-dashboard screen round the picture: it shows its own document's zone
function Editor({ envelope, card }: { envelope: DashboardEnvelope; card: string }) {
  useShownZone('')
  return createElement(DraftPreviewPane, { key: card, envelope })
}

describe('the picture of an AI draft', () => {
  it('of a second draft reads its own variables, not those of the draft before it', async () => {
    net.answer = (path, p) => (path.endsWith('/labels') ? { available: true, values: p.label === 'node' ? ['node-1'] : ['prod'] } : { available: true, results: [{ metric: {}, value: 7 }] })
    const by = (name: string) => draft(board({ a: stat('Restarts', `sum(restarts{${name}="$${name}"})`) }, { variables: [{ name, kind: 'query', store: 'prometheus', query: { fn: 'label_values', label: name } }] }))
    const client = appQueryClient()
    mounted = await mount(tree(client, createElement(Editor, { card: 'c1', envelope: by('namespace') })))
    await mounted.settle()
    expect(net.calls.at(-1)).toContain('restarts{namespace="prod"}')
    await mounted.render(tree(client, createElement(Editor, { card: 'c2', envelope: by('node') })))
    await mounted.settle()
    expect(net.calls.at(-1)).toContain('restarts{node="node-1"}')
  })

  it('writes the times of its panels in the zone of the draft, as the saved dashboard will', async () => {
    const at = Date.parse('2027-01-15T08:00:00Z') / 1000
    net.answer = (path) => (path.endsWith('query_range') ? { available: true, results: [{ metric: { pod: 'web' }, points: [{ t: at, v: 1 }, { t: at + 60, v: 0 }] }] } : { available: true, results: [] })
    const doc = draft(board({ a: stat('State', 'up', 0, { kind: 'state-timeline' }) }, { time: { from: '2027-01-15T07:00:00Z', to: '2027-01-15T09:00:00Z' }, timezone: 'Asia/Kolkata' }))
    const times = (m: Mounted) => [...new Set(m.text().match(/2027-01-15 \d\d:\d\d:\d\d/g) ?? [])].sort()
    mounted = await mount(tree(appQueryClient(), createElement(Editor, { card: 'c1', envelope: doc })))
    await mounted.settle()
    const picture = times(mounted)
    await mounted.unmount()
    mounted = await mount(tree(appQueryClient(), createElement(DashboardView, { envelope: saved(doc) })))
    await mounted.settle()
    expect(times(mounted)).toEqual(['2027-01-15 12:30:00', '2027-01-15 14:30:00'])
    expect(picture).toEqual(times(mounted))
  })

  it('says the range it draws, and that rollout and event annotations show after save only when the draft asks for them', async () => {
    net.answer = () => ({ available: true, results: [] })
    const chart = { a: stat('CPU', 'up', 0, { kind: 'timeseries' }) }
    const line = async (more: Record<string, unknown>) => {
      await mounted?.unmount()
      mounted = await mount(tree(appQueryClient(), createElement(DraftPreviewPane, { envelope: draft(board(chart, more)) })))
      await mounted.settle()
      return mounted.text()
    }
    const plain = await line({})
    expect(plain).toContain('This picture: Last 1h')
    expect(plain).not.toContain('once the dashboard is saved')
    expect(await line({ time: { from: '2027-01-15T07:00:00Z', to: '2027-01-15T09:00:00Z' }, timezone: 'Asia/Kolkata' })).toContain('2027-01-15 12:30:00 to 2027-01-15 14:30:00 UTC+5:30')
    expect(await line({ ext: { 'kubeast.annotations': { rollouts: true } } })).toContain('Its annotations show once the dashboard is saved.')
    expect(await line({ ext: { 'kubeast.annotations': { events: 'warning' } } })).toContain('once the dashboard is saved')
    expect(await line({ ext: { 'kubeast.annotations': { queries: ['deploys > 0'] } } })).toContain('once the dashboard is saved')
  })

  it('has no way to Explore in the menu of its panels: it would leave the screen and lose the draft', async () => {
    net.answer = () => ({ available: true, results: [{ metric: {}, value: 7 }] })
    mounted = await mount(tree(appQueryClient(), createElement(DraftPreviewPane, { envelope: draft(board({ a: stat('CPU', 'up') })) })))
    await mounted.settle()
    await mounted.click(mounted.find('panel-menu'))
    expect(mounted.find('panel-menu-explore')).toBeNull()
    expect(mounted.text()).toContain('Put the draft into the editor first')
  })
})
