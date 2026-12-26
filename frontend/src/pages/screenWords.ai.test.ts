import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'
import { UnviewableClusterNotice } from '@/components/UnviewableClusterNotice'
import { ResourceModal } from './dashboard/modals/ResourceModal'
import Timeline from './Timeline'
import HTTPRoutes from './gateway/HTTPRoutes'
import GRPCRoutes from './gateway/GRPCRoutes'
import Gateways from './gateway/Gateways'
import GatewayClasses from './gateway/GatewayClasses'

// What a screen shows is what the floating chat is told: the problem rows of the Gateway API lists, how many a window's
// search keeps, what a timeline could not read and the notice of a cluster that cannot be viewed.

vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10 }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
const cluster = vi.hoisted(() => ({ refused: false }))
vi.mock('@/contexts/ClusterContext', async (original) => ({ ...(await original<object>()), useCluster: () => ({ currentCluster: 'kind-a', refusedAddress: cluster.refused, dismissRefusedAddress: () => {} }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [{ id: 'kind-a', display_name: 'Kind A' }] }) }))
type Layer = { source?: string; part?: boolean; summary: string; data?: Record<string, any> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input) layers.push(input) } }))

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { layers.length = 0; cluster.refused = false })

function draw(screen: ComponentType<any>, props: object = {}, data: [unknown[], unknown][] = []) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  for (const [key, answer] of data) qc.setQueryData(key, answer)
  renderToStaticMarkup(createElement(MemoryRouter, null, createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(screen, props)))))
}
const told = (source = 'base') => layers.filter((l) => (l.source ?? 'base') === source).at(-1)

const row = (name: string, status: string, more: object = {}) => ({ name, namespace: 'shop', status, hostnames: [], created_at: '', ...more })

describe('a Gateway API list told to the floating chat', () => {
  // refused by a parent with its references resolved; not judged yet; fine
  const routes = [
    row('refused', 'Accepted(False)', { accepted: false, resolved_refs: true }),
    row('waiting', 'Unknown', { accepted: false, resolved_refs: false }),
    row('fine', 'Accepted', { accepted: true, resolved_refs: true }),
  ]
  it.each([['HTTPRoute', HTTPRoutes, 'httproutes'], ['GRPCRoute', GRPCRoutes, 'grpcroutes']] as const)('lists as problems the %s rows its Status column calls False', (kind, screen, key) => {
    draw(screen, {}, [[['gateway', key, 'all'], routes]])
    expect(told()?.summary).toBe(`⚠️ all namespaces ${kind}: 3 (Accepted(False) 1, Unknown 1)`)
    expect(told()?.data?.problematic_items.map((r: any) => r.name)).toEqual(['refused'])
  })

  it.each([['Gateway', Gateways, ['gateway', 'gateways', 'all'], 'all namespaces Gateway'], ['GatewayClass', GatewayClasses, ['gateway', 'gatewayclasses'], 'GatewayClass']] as const)('and of %s', (_kind, screen, key, said) => {
    draw(screen, {}, [[[...key], [row('bad', 'Accepted(False)', { accepted: false, programmed: true }), row('new', 'Unknown', { accepted: false, programmed: false })]]])
    expect(told()?.summary).toBe(`⚠️ ${said}: 2 (Accepted(False) 1, Unknown 1)`)
    expect(told()?.data?.problematic_items.map((r: any) => r.name)).toEqual(['bad'])
  })

  // as the Status column and the cards say it: a row on another page that no controller has judged
  it.each([
    ['Gateway', Gateways, ['gateway', 'gateways', 'all'], { accepted: true, programmed: true }], ['GatewayClass', GatewayClasses, ['gateway', 'gatewayclasses'], { accepted: true }],
    ['HTTPRoute', HTTPRoutes, ['gateway', 'httproutes', 'all'], { accepted: true, resolved_refs: true }], ['GRPCRoute', GRPCRoutes, ['gateway', 'grpcroutes', 'all'], { accepted: true, resolved_refs: true }],
  ] as const)('counts the %s rows no controller has judged, on whichever page, and calls them no fault', (kind, screen, key, fine) => {
    const rows = Array.from({ length: 11 }, (_, i) => row(`a${String(i).padStart(2, '0')}`, 'Accepted', fine))
    draw(screen, {}, [[[...key], [...rows, row('z', 'Unknown', { accepted: false, programmed: false, resolved_refs: false })]]])
    expect(told()?.data?.visible_items.map((r: any) => r.name)).not.toContain('z')
    expect(told()?.summary).toMatch(new RegExp(`^[^⚠]*${kind}: 12 \\(Unknown 1\\)$`))
    expect(told()?.data?.stats).toMatchObject({ total: 12, unknown: 1, broken: {}, ...(kind === 'Gateway' ? { programmed: 11 } : {}) })
    expect(told()?.data?.problematic_items).toBeUndefined()
  })
})

describe("a dashboard window's search", () => {
  it('tells how many it keeps of how many there are', () => {
    draw(ResourceModal, {
      selectedResourceType: 'services', onClose: () => {}, selectedStat: { name: 'Services' }, isLoading: false, resourceCount: 120,
      searchQuery: 'web', setSearchQuery: () => {}, filteredResources: [{ name: 'web', namespace: 'shop' }],
    })
    expect(told('ResourceModal')?.summary).toBe('Services list: 1 of 120 (search "web")')
  })
})

describe('a timeline some namespaces did not answer', () => {
  const timeline = (not_read_in?: object) => ({ events: [], rollout_history: [], summary: { total_events: 2, total_rollouts: 0, warning_count: 0, events_matching: 2, not_read_in } })
  it('is not told as all namespaces', () => {
    draw(Timeline, {}, [[['timeline', '*', 24, 'all'], timeline({ events: 'team-b: forbidden' })]])
    expect(told()?.summary).not.toContain('all namespaces')
    expect(told()?.summary).toContain('some not read')
  })
  it('is, when all were read', () => {
    draw(Timeline, {}, [[['timeline', '*', 24, 'all'], timeline()]])
    expect(told()?.summary).toContain('timeline · all namespaces ·')
  })
})

describe('the notice of a cluster that cannot be viewed', () => {
  it('is told in the words shown, as a part of the page', () => {
    cluster.refused = true
    draw(UnviewableClusterNotice)
    expect(told('UnviewableCluster')).toMatchObject({ part: true, summary: "You can't view the cluster that was asked for. Kind A is shown instead.", data: { shown_cluster: 'kind-a' } })
  })
  it('adds nothing without one', () => {
    draw(UnviewableClusterNotice)
    expect(layers).toEqual([])
  })
})
