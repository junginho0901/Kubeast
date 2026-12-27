import { act, createElement } from 'react'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { environmentManager, focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'

// A cluster whose list of stores was not read is asked again every 30 s, and a link to Explore runs once it is read.

let box = ''
let go: ((to: string) => void) | undefined
function Go() { go = useNavigate(); return null }
const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn(), labels: vi.fn(async () => ({})), metrics: vi.fn(), logql: vi.fn(async () => ({ available: true, streams: [] })), logLabels: vi.fn(async () => ({})) }))
vi.mock('../api', () => ({ queryApi: api, traceApi: {}, QUERY_BASE: '/obs', dashboardsApi: { list: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn() } }))
const features = vi.hoisted(() => vi.fn())
vi.mock('@/services/api', async (orig) => { const real = await orig<typeof import('@/services/api')>(); return { ...real, api: { ...real.api, getClusterFeatures: features } } })
vi.mock('@/modules/dashboards/PanelFrame', () => ({ default: () => createElement('div', { 'data-testid': 'result-panel' }) }))
vi.mock('./QueryEditor', () => ({ default: (p: { value: string }) => { box = p.value; return null } }))
vi.mock('./QueryBox', () => ({ default: (p: { value: string }) => { box = p.value; return null } }))

import en from '@/i18n/locales/en.json'
import { mount, type Mounted } from '@/testing/renderTest'
import { addDashboardsStrings } from '../strings'
import { ClusterContext } from '@/contexts/ClusterContext'
import { PageContextCtx } from '@/components/PageContext'
import ExplorePage from './ExplorePage'

const store = (clusters: string[], clustersUnread?: boolean) => {
  const one = { enabled: true, clusters, ...(clustersUnread ? { clustersUnread } : {}) }
  return { prometheus: { enabled: false }, logSearch: one, traceStore: one }
}
const page = {
  pageType: 'other', pageTitle: '', path: '/explore', registerLayer: () => {}, unregisterLayer: () => {}, consumeContextChanged: () => false,
  getSnapshot: () => ({ pageType: 'other', pageTitle: '', path: '/explore', snapshotAt: '', contextChanged: false, overlays: [] }),
}
let m: Mounted | null = null
afterEach(async () => { await m?.unmount(); m = null; vi.useRealTimers(); features.mockReset() })

async function open() {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  // the test has no window of its own at import: react-query would take it for a server and poll nothing
  environmentManager.setIsServer(() => false)
  focusManager.setFocused(true)
  const i18n = i18next.createInstance()
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['me'], { permissions_matrix: { 'kind-a': ['resource.dashboard.read', 'resource.pod.read'] }, cluster_namespaces: {} })
  qc.setQueryData(['clusters-accessible'], [{ id: 'kind-a', display_name: 'Kind A' }])
  m = await mount(createElement(MemoryRouter, { initialEntries: ['/explore?cluster=kind-a&store=loki&expr=%7Ba%3D%22b%22%7D&from=now-1h&to=now'] },
    createElement(QueryClientProvider, { client: qc },
      createElement(I18nextProvider, { i18n },
        createElement(ClusterContext.Provider, { value: { currentCluster: 'kind-a', setCurrentCluster: () => {}, forgetCluster: () => {}, isSwitching: false } as never },
          createElement(PageContextCtx.Provider, { value: page as never }, createElement(ExplorePage), createElement(Go)))))))
  await m.settle()
  return m
}
const pass = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }); await m!.settle() }

describe('a list of stores that was not read', () => {
  it('is read again after 30 s, runs the link once read, and is then left alone', async () => {
    features.mockResolvedValueOnce(store([], true)).mockResolvedValue(store(['kind-a']))
    await open()
    expect(m!.find('explore-ran')).toBeFalsy()
    expect(features).toHaveBeenCalledTimes(1)
    await pass(31_000)
    expect(features).toHaveBeenCalledTimes(2)
    expect(m!.find('explore-ran')).toBeTruthy()
    await pass(95_000)
    expect(features).toHaveBeenCalledTimes(2)
  })

  it('follows an address changed while it waits, in the box and in the run', async () => {
    features.mockResolvedValueOnce(store([], true)).mockResolvedValue(store(['kind-a']))
    await open()
    await act(async () => { go!('/explore?cluster=kind-a&store=loki&expr=%7Bc%3D%22d%22%7D&from=now-6h&to=now') })
    await m!.settle()
    expect(box).toBe('{c="d"}')
    await pass(31_000)
    expect(box).toBe('{c="d"}')
    expect(m!.find('explore-ran')).toBeTruthy()
  })

  it('is not read again once the read is refused', async () => {
    features.mockResolvedValueOnce(store([], true)).mockRejectedValue(Object.assign(new Error('refused'), { response: { status: 403 } }))
    await open()
    await pass(31_000)
    const after = features.mock.calls.length
    await pass(125_000)
    expect(features).toHaveBeenCalledTimes(after)
  })

  it('is not read again where the list was read', async () => {
    features.mockResolvedValue(store(['kind-a']))
    await open()
    await pass(95_000)
    expect(features).toHaveBeenCalledTimes(1)
  })
})
