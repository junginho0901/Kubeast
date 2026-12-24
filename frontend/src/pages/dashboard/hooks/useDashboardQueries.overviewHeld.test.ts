import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { useDashboardQueries } from './useDashboardQueries'

// The cluster overview read again every 15 s: a failure while the last answer is held keeps the numbers and is told as a failure line; one with none held is the page's failure.

vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
const KEY = ['cluster-overview', 'c1']
const failed = (qc: QueryClient) => {
  const q = qc.getQueryCache().build(qc, { queryKey: KEY })
  q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: { response: { status: 502, data: { detail: 'down' } }, message: 'x' } as never, errorUpdatedAt: 1, errorUpdateCount: 1 })
}
function read(held: boolean) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
  if (held) qc.setQueryData(KEY, { nodes: 3 })
  failed(qc)
  let out: ReturnType<typeof useDashboardQueries> | undefined
  const C = () => { out = useDashboardQueries({ selectedResourceType: null, selectedPodStatus: null, isIssuesModalOpen: false, issuesWindowMinutes: null, includeRestartHistory: false, isStorageModalOpen: false, isOptimizationModalOpen: false, optimizationNamespace: 'all', storageActiveTab: 'pvcs', podQuery: { q: '', page: 1 } }); return null }
  renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(C)))
  return out!
}

describe('Dashboard overview read failure', () => {
  it('no answer held: the overview failed', () => {
    const r = read(false)
    expect(r.isOverviewError).toBe(true)
    expect(r.overviewError).toBeTruthy()
    expect(r.overviewReadAgainFailed).toBeNull()
  })
  it('an answer held: the numbers stay and the failure is a line', () => {
    const r = read(true)
    expect(r.overview).toEqual({ nodes: 3 })
    expect(r.isOverviewError).toBe(false)
    expect(r.overviewError).toBeUndefined()
    expect(r.overviewReadAgainFailed?.reason).toContain('down')
  })
})
