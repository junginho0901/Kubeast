import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const update = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => ({})))
vi.mock('@/services/api/clusters', async (original) => {
  const real = await original<typeof import('@/services/api/clusters')>()
  return { ...real, clustersApi: { ...real.clustersApi, updateCluster: update } }
})
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
// asked only for a kubeconfig that cannot be compared (kubeconfigNotCompared.test.ts)
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => false }))
// the window's own frame (focus, portal) is not what this test holds: the fake page has no focus search
vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: (p: { children?: unknown }) => p.children }))

import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mount, type Mounted } from '@/testing/renderTest'
import EditClusterDialog from '@/pages/admin/EditClusterDialog'
import { formOfStore, updateBody } from '@/pages/admin/clusterStoresService'
import type { ClusterMeta } from '@/services/api/clusters'
import type { ClusterStore } from '@/services/api/clusterStores'
import en from '@/i18n/locales/en.json'
import storesSource from './ClusterStores.tsx?raw'
import clustersSource from './Clusters.tsx?raw'

// New credentials go with the address the window showed; the server refuses them when it holds another one, and the
// window says so and offers to read the cluster again.

let mounted: Mounted | null = null
let i18n: ReturnType<typeof i18next.createInstance>
afterEach(async () => { await mounted?.unmount(); mounted = null })
beforeEach(async () => {
  update.mockClear()
  i18n = i18next.createInstance()
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

const shownCluster = {
  id: 'c1', display_name: 'one', mode: 'external', is_self_cluster: false,
  prometheus_url: 'http://prom.example.com:9090', log_search_url: 'loki+http://loki.example.com:3100', trace_store_url: 'tempo+http://tempo.example.com:3200', trace_store_cluster_value: 'c1',
} as unknown as ClusterMeta

async function open() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  qc.setQueryData(['cluster-features', 'c1'], { prometheus: { enabled: true }, logSearch: { enabled: true, clusters: [] }, traceStore: { enabled: true, clusters: [] } })
  const onReread = vi.fn()
  mounted = await mount(createElement(I18nextProvider, { i18n }, createElement(QueryClientProvider, { client: qc }, createElement(EditClusterDialog, { cluster: shownCluster, onClose: () => {}, onSaved: () => {}, onReread }))))
  await mounted.settle()
  return { m: mounted, onReread }
}

const bearer = async (m: Mounted, signal: string) => {
  await m.click(m.find(`edit-${signal}-auth`))
  await m.click(m.findAll((o) => o.attributes.role === 'option' && o.textContent === 'Bearer token')[0] ?? null)
  await m.settle()
  await m.change(m.find(`edit-${signal}-token`), 't')
  await m.settle()
}
const save = async (m: Mounted) => { await m.click(m.find('edit-submit')); await m.settle() }
const sent = () => (update.mock.calls[0] as [string, Record<string, unknown>])[1]

describe('new credentials and the address they are for', () => {
  it('sends the shown address of each store that gets them, and of no other', async () => {
    const { m } = await open()
    await bearer(m, 'prometheus')
    await bearer(m, 'logsearch')
    await bearer(m, 'tracestore')
    await save(m)
    expect(sent()).toMatchObject({ prometheus_url_seen: shownCluster.prometheus_url, log_search_url_seen: shownCluster.log_search_url, trace_store_url_seen: shownCluster.trace_store_url })
    await m.unmount()
    update.mockClear()
    const one = await open()
    await bearer(one.m, 'prometheus')
    await save(one.m)
    expect(Object.keys(sent()).filter((k) => k.endsWith('_seen'))).toEqual(['prometheus_url_seen'])
  })

  it('says the address changed and reads again, with Save off', async () => {
    update.mockRejectedValueOnce({ response: { status: 409, data: { code: 'store_address_changed', detail: 'x' } } })
    const { m, onReread } = await open()
    expect(m.find('edit-reread')).toBeNull()
    await bearer(m, 'prometheus')
    await save(m)
    expect(m.text()).toContain('The address changed meanwhile')
    expect(m.props(m.find('edit-submit')).disabled).toBe(true)
    await m.click(m.find('edit-reread'))
    expect(onReread).toHaveBeenCalled()
  })

  it('says a kubeconfig of the same save was replaced', async () => {
    update.mockRejectedValueOnce({ response: { status: 409, data: { code: 'store_address_changed', kubeconfig_replaced: 'true', detail: 'x' } } })
    const { m } = await open()
    await bearer(m, 'prometheus')
    await save(m)
    expect(m.text()).toContain('The new kubeconfig was saved')
    expect(m.text()).not.toContain('nothing was saved')
  })

  it('a store form sends the shown address with new credentials only', () => {
    const store: ClusterStore = { signal: 'metrics', name: 'default', kind: 'prometheus', url: 'http://prom.example.com:9090', is_default: true, auth: true, created_at: '', updated_at: '' }
    expect(updateBody(store, { ...formOfStore(store), authType: 'bearer', token: 't' })).toEqual({ auth: { type: 'bearer', token: 't' }, url_seen: store.url })
    expect(updateBody(store, { ...formOfStore(store), authType: 'none' })).toEqual({ auth: { type: 'none' } })
  })

  it('the store form and the cluster list offer the read again', () => {
    expect(storesSource).toContain('cluster-store-reread')
    expect(clustersSource).toContain('onReread=')
    // a changed store address is in the cluster list too, which the cluster window reads
    expect(storesSource).toContain("queryKey: ['clusters-all']")
  })
})
