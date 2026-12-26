import { createElement, type ReactNode } from 'react'
import { mount, type Mounted } from '@/testing/renderTest'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ClusterProvider } from '@/contexts/ClusterProvider'
import { useObsSources } from '@/hooks/useObsSources'
import ClusterStores from './ClusterStores'

// A change to a cluster's stores reads the cluster's features again: the window's own lines and what is mounted under
// it (the sidebar's menu) follow the change.

const server = vi.hoisted(() => ({ stores: [] as object[], asked: 0 }))
vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/services/api/clusterStores', () => ({
  clusterStoresApi: {
    list: async () => ({ items: server.stores, maxPerSignal: 5 }),
    remove: async () => { server.stores = [] },
    update: async () => ({}),
  },
}))
vi.mock('@/services/api', async (original) => {
  const real = await original<typeof import('@/services/api')>()
  const getClusterFeatures = async () => {
    server.asked += 1
    return { prometheus: { enabled: false }, logSearch: { enabled: true, clusters: server.stores.length ? ['c1'] : [] } }
  }
  return { ...real, api: { ...real.api, getClusterFeatures } }
})

let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null })

// a reader mounted under the window, as the sidebar is
function Under() {
  return createElement('p', { 'data-testid': 'under' }, useObsSources('c1', { metrics: false }).logs.state)
}

async function draw() {
  server.asked = 0
  server.stores = [{ signal: 'logs', name: 'two', kind: 'loki', url: 'http://loki:3100' }]
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } })
  qc.setQueryData(['clusters-accessible'], [{ id: 'c1', display_name: 'one' }])
  qc.setQueryData(['cluster-stores', 'c1'], { items: server.stores, maxPerSignal: 5 })
  qc.setQueryData(['me'], { permissions_matrix: { '*': ['admin.clusters.update', 'resource.pod.read'] } })
  qc.setQueryData(['cluster-features', 'c1'], { prometheus: { enabled: false }, logSearch: { enabled: true, clusters: ['c1'] } })
  mounted = await mount(createElement(MemoryRouter, { initialEntries: ['/?cluster=c1'] },
    createElement(QueryClientProvider, { client: qc }, createElement(ClusterProvider, null,
      createElement(Under),
      createElement(ClusterStores, { cluster: { id: 'c1', display_name: 'one' } as never, onClose: () => undefined })))))
  await mounted.settle()
  return { m: mounted, qc }
}

describe('a changed store', () => {
  it('reads the features again when a default is chosen', async () => {
    const { m, qc } = await draw()
    await m.click(m.find('cluster-store-default-logs/two'))
    await m.settle()
    expect(server.asked).toBe(1)
    expect(qc.getQueryState(['cluster-features', 'c1'])!.error).toBeNull()
  })

  it('says the signal is off after the last store is deleted, to the window and to what is under it', async () => {
    const { m } = await draw()
    expect(m.find('under')!.textContent).toBe('on')
    await m.click(m.find('cluster-store-delete-logs/two'))
    await m.settle()
    await m.click(m.find('cluster-store-delete-go'))
    await m.settle()
    await m.settle()
    expect(m.find('under')!.textContent).toBe('off')
    expect(m.find('cluster-stores-none-logs')?.textContent ?? '').not.toContain('install-wide store (')
  })
})
