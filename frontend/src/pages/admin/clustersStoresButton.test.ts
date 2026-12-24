import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import { ClusterProvider } from '@/contexts/ClusterProvider'
import type { ClusterFeatures } from '@/services/api'
import { PageContextProvider } from '@/components/PageContextProvider'
import AdminClusters from './Clusters'

// The stores window belongs to the dashboards module: with the module off the cluster list is the 0.8.4 one and has
// no Stores button (docs/core-and-modules.md, rule 2); with it on, every row has one.

function draw(modulesOn: string[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const clusters = [{ id: 'c1', display_name: 'one' }, { id: 'c2', display_name: 'two' }]
  qc.setQueryData(['clusters-accessible'], clusters)
  qc.setQueryData(['clusters-all'], clusters)
  qc.setQueryData(['cluster-features', 'c1'], { prometheus: { enabled: true }, modules: { enabled: modulesOn } } satisfies ClusterFeatures)
  return renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/admin/clusters?cluster=c1'] },
    createElement(QueryClientProvider, { client: qc }, createElement(ClusterProvider, null, createElement(PageContextProvider, null, createElement(AdminClusters))))))
}

describe('the Stores button of the cluster list', () => {
  it('is not drawn while the dashboards module is off', () => {
    for (const on of [[], ['console'], ['console', 'deploy', 'ci']]) {
      const html = draw(on)
      expect(html, on.join()).toContain('cluster-test-c1')
      expect(html, on.join()).not.toContain('stores-cluster-')
    }
  })

  it('is drawn on every row once the module is on', () => {
    const html = draw(['console', 'dashboards'])
    expect(html).toContain('stores-cluster-c1')
    expect(html).toContain('stores-cluster-c2')
  })
})
