import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/pages/admin/ClusterStores', () => ({ default: () => null }))
vi.mock('@/pages/admin/RegisterClusterDialog', () => ({ default: () => null }))
vi.mock('@/pages/admin/ClusterCheck', () => ({ default: () => null }))
const clustersApiMock = vi.hoisted(() => ({ listClusters: vi.fn() }))
vi.mock('@/services/api/clusters', async (original) => {
  const real = await original<typeof import('@/services/api/clusters')>()
  return { ...real, clustersApi: { ...real.clustersApi, ...clustersApiMock } }
})
vi.mock('@/hooks/useAdaptiveTable', () => ({
  useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10 }),
}))

import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mount, type Mounted } from '@/testing/renderTest'
import { ClusterProvider } from '@/contexts/ClusterProvider'
import type { ClusterFeatures } from '@/services/api'
import { PageContextProvider } from '@/components/PageContextProvider'
import AdminClusters from '@/pages/admin/Clusters'

// Admin > Clusters shows each write button only to a person whose permission its route asks (register admin.clusters.create,
// edit admin.clusters.update, delete admin.clusters.delete, the access list admin.users.update): a holder of the list alone,
// as the Stores window's reader is, sees the list and the Test button and none that writes.

let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null })

async function page(permissions: string[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const clusters = [{ id: 'c1', display_name: 'one' }]
  clustersApiMock.listClusters.mockReset()
  clustersApiMock.listClusters.mockResolvedValue(clusters)
  qc.setQueryData(['clusters-accessible'], clusters)
  qc.setQueryData(['clusters-all'], clusters)
  qc.setQueryData(['me'], { permissions_matrix: { '*': permissions } })
  qc.setQueryData(['cluster-features', 'c1'], { prometheus: { enabled: true }, modules: { enabled: ['console', 'dashboards'] } } satisfies ClusterFeatures)
  mounted = await mount(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: ['/admin/clusters?cluster=c1'] },
    createElement(ClusterProvider, null, createElement(PageContextProvider, null, createElement(AdminClusters))))))
  await mounted.settle()
  return mounted
}

describe('the buttons of Admin > Clusters that write', () => {
  it('are not there for a holder of the list alone, who keeps Test and Stores', async () => {
    const m = await page(['admin.clusters.list'])
    expect(m.find('cluster-test-c1')).not.toBeNull()
    expect(m.find('stores-cluster-c1')).not.toBeNull()
    for (const id of ['register-cluster-btn', 'edit-cluster-c1', 'delete-cluster-c1', 'access-cluster-c1']) expect(m.find(id), id).toBeNull()
  })

  it('come with their own permission, each apart from the others', async () => {
    const own: Array<[string, string]> = [['admin.clusters.create', 'register-cluster-btn'], ['admin.clusters.update', 'edit-cluster-c1'], ['admin.clusters.delete', 'delete-cluster-c1'], ['admin.users.update', 'access-cluster-c1']]
    for (const [perm, id] of own) {
      const m = await page(['admin.clusters.list', perm])
      for (const [, other] of own) expect(m.find(other) !== null, `${perm} -> ${other}`).toBe(other === id)
      await mounted?.unmount()
    }
  })
})
