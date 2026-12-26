import { createElement, type ReactNode } from 'react'
import { mount, type Mounted } from '@/testing/renderTest'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ClusterProvider } from '@/contexts/ClusterProvider'
import ClusterStores from './ClusterStores'

// A change to a cluster's stores marks the features the screens hold as old, so the next screen that reads them asks
// again. The window itself does not read them again while it is open.

vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/services/api/clusterStores', () => ({
  clusterStoresApi: { list: async () => ({ items: [{ signal: 'logs', name: 'two', kind: 'loki', url: 'http://loki:3100' }], maxPerSignal: 5 }), update: async () => ({}) },
}))

let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null })

describe('a changed default store', () => {
  it('marks the cluster features old and reads nothing for it', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(['cluster-stores', 'c1'], { items: [{ signal: 'logs', name: 'two', kind: 'loki', url: 'http://loki:3100' }], maxPerSignal: 5 })
    qc.setQueryData(['me'], { permissions_matrix: { '*': ['admin.clusters.update'] } })
    qc.setQueryData(['cluster-features', 'c1'], { prometheus: { enabled: false } })
    mounted = await mount(createElement(MemoryRouter, null,
      createElement(QueryClientProvider, { client: qc }, createElement(ClusterProvider, null,
        createElement(ClusterStores, { cluster: { id: 'c1', display_name: 'one' } as never, onClose: () => undefined })))))
    await mounted.settle()
    await mounted.click(mounted.find('cluster-store-default-logs/two'))
    await mounted.settle()
    const state = qc.getQueryState(['cluster-features', 'c1'])!
    expect(state.isInvalidated).toBe(true)
    expect(state.error).toBeNull()
    expect(state.fetchStatus).toBe('idle')
  })
})
