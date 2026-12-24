import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import { ClusterProvider } from '@/contexts/ClusterProvider'
import type { ClusterFeatures } from '@/services/api'
import { PageContextProvider } from '@/components/PageContextProvider'
import AdminClusters from './Clusters'

// The Data sources line of the menu leads to /admin/clusters#stores: the Stores window of the cluster that is chosen
// is open there at once, not the whole list alone. With the dashboards module off the page is the 0.8.4 one (no window),
// and with no cluster chosen (or a chosen one the list does not hold) the list is shown as before.

vi.mock('./ClusterStores', () => ({
  default: (p: { cluster: { id: string } }) => createElement('div', { 'data-testid': 'stores-window', 'data-cluster': p.cluster.id }),
}))

function draw(entry: string, modulesOn: string[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const clusters = [{ id: 'c1', display_name: 'one' }, { id: 'c2', display_name: 'two' }]
  qc.setQueryData(['clusters-accessible'], clusters)
  qc.setQueryData(['clusters-all'], clusters)
  qc.setQueryData(['cluster-features', 'c1'], { prometheus: { enabled: true }, modules: { enabled: modulesOn } } satisfies ClusterFeatures)
  return renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [entry] },
    createElement(QueryClientProvider, { client: qc }, createElement(ClusterProvider, null, createElement(PageContextProvider, null, createElement(AdminClusters))))))
}

describe('the Data sources line on the cluster list', () => {
  it('opens the Stores window of the chosen cluster', () => {
    const html = draw('/admin/clusters?cluster=c2#stores', ['console', 'dashboards'])
    expect(html).toContain('data-cluster="c2"')
    expect(draw('/admin/clusters?cluster=c1#stores', ['console', 'dashboards'])).toContain('data-cluster="c1"')
  })

  it('draws no window without the address part', () => {
    expect(draw('/admin/clusters?cluster=c1', ['console', 'dashboards'])).not.toContain('stores-window')
  })

  it('draws the list alone when no cluster is chosen or the chosen one is not in the list', () => {
    expect(draw('/admin/clusters#stores', ['console', 'dashboards'])).not.toContain('stores-window')
    expect(draw('/admin/clusters?cluster=gone#stores', ['console', 'dashboards'])).not.toContain('stores-window')
  })

  it('draws no window while the dashboards module is off', () => {
    expect(draw('/admin/clusters?cluster=c1#stores', ['console'])).not.toContain('stores-window')
  })
})
