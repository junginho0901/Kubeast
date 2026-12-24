import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import { ClusterProvider } from '@/contexts/ClusterProvider'
import { PageContextProvider } from '@/components/PageContextProvider'
import AdminClusters from './Clusters'

// Check asks the cluster as the person who pressed it, and its route is for those who register or edit clusters
// (admin.clusters.create or admin.clusters.update): the others are not shown a button the server refuses.

function draw(globalPermissions: string[] | null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const clusters = [{ id: 'c1', display_name: 'one' }, { id: 'c2', display_name: 'two' }]
  qc.setQueryData(['clusters-accessible'], clusters)
  qc.setQueryData(['clusters-all'], clusters)
  if (globalPermissions) qc.setQueryData(['me'], { permissions_matrix: { '*': globalPermissions } })
  return renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/admin/clusters?cluster=c1'] },
    createElement(QueryClientProvider, { client: qc }, createElement(ClusterProvider, null, createElement(PageContextProvider, null, createElement(AdminClusters))))))
}

describe('the Check button of the cluster list', () => {
  it('is drawn on every row for a person who may register clusters, and for one who may edit them', () => {
    for (const perms of [['admin.clusters.list', 'admin.clusters.create'], ['admin.clusters.list', 'admin.clusters.update'], ['*']]) {
      const html = draw(perms)
      expect(html, perms.join()).toContain('check-cluster-c1')
      expect(html, perms.join()).toContain('check-cluster-c2')
    }
  })

  it('is not drawn for a person who may only list or delete clusters, nor before the person is known', () => {
    for (const perms of [['admin.clusters.list'], ['admin.clusters.list', 'admin.clusters.delete'], [], null]) {
      const html = draw(perms)
      expect(html, String(perms)).toContain('cluster-test-c1')
      expect(html, String(perms)).not.toContain('check-cluster-')
    }
  })
})
