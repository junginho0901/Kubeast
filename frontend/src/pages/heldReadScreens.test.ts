import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { useClusterPodsQuery } from './cluster-view/hooks/useClusterPodsQuery'
import { useAdminUserData } from './admin-users/useAdminUserData'
import { failureSince } from '@/hooks/useHeldRead'
import { useDashboardQueries } from './dashboard/hooks/useDashboardQueries'
import { useGPUDashboardData } from './gpu/gpu-dashboard/useGPUDashboardData'

// One rule for a read again after an answer was held: a refusal (403) takes the answer down; another failure (502) keeps it
// with a failure line. Cost, Policy Reports, Advanced Search and the OAuth list have their own screen tests.

describe('GPU dashboard data', () => {
  const key = ['gpu', 'dashboard', 'dra-publication']
  const numbers = { total_gpu_capacity: 4, total_gpu_allocatable: 4, total_gpu_used: 1, total_gpu_waiting: 0, gpu_nodes: [], gpu_pods: [], device_plugins: [], vendors: [] }
  const open = (status: number) => { const qc = client(); qc.setQueryData(key, numbers); failed(qc, key, status); return probe(qc, () => useGPUDashboardData()) }
  it('403 after it was read takes the numbers down', () => {
    const r = open(403)
    expect(r.data).toBeUndefined()
    expect(r.isError).toBe(true)
    expect(r.readAgainFailed).toBeNull()
  })
  it('502 after it was read keeps the numbers and hands over the failure', () => {
    const r = open(502)
    expect(r.data).toEqual(numbers)
    expect(r.readAgainFailed?.reason).toContain('s502')
  })
  it('does not take the answer GPU Nodes and GPU Pods read, which was not asked for the DRA pools', () => {
    const qc = client()
    qc.setQueryData(['gpu', 'dashboard'], numbers)
    expect(probe(qc, () => useGPUDashboardData()).data).toBeUndefined()
  })
})

vi.mock('@/services/useKubeWatchList', () => ({ LIST_GATHER_MS: 100, useKubeWatchList: () => {} }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))

const err = (status: number) => ({ response: { status, data: { detail: `s${status}` } }, message: 'x' })
function failed(qc: QueryClient, key: unknown[], status: number, at = 1000) {
  const q = qc.getQueryCache().build(qc, { queryKey: key })
  q.setState({ ...q.state, status: 'error', fetchStatus: 'idle', error: err(status) as never, errorUpdatedAt: at, errorUpdateCount: 1 })
}
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } })
function probe<T>(qc: QueryClient, use: () => T): T {
  let out: T | undefined
  const C = () => { out = use(); return null }
  renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(C)))
  return out as T
}

describe('Cluster View: pods map', () => {
  const key = ['cluster-view', 'nodes', { namespace: undefined, q: undefined }]
  const summary = { nodes: [], total: 1, all: 1, revision: 'r', source: 'index' }
  const open = (status: number) => { const qc = client(); qc.setQueryData(key, summary); failed(qc, key, status); return probe(qc, () => useClusterPodsQuery({ selectedNamespace: 'all', search: '' })) }
  it('403 after it was read takes the map down and says refused', () => {
    const r = open(403)
    expect(r.summary).toBeUndefined()
    expect(r.summaryReadError).toBeTruthy()
  })
  it('502 after it was read keeps the map with a failure line', () => {
    const r = open(502)
    expect(r.summary).toEqual(summary)
    expect(r.summaryReadError).toBeNull()
    expect(r.readAgainFailed?.reason).toContain('s502')
  })
})

describe('Admin users', () => {
  const key = ['admin-users', 'all']
  const open = (status: number) => { const qc = client(); qc.setQueryData(key, [{ id: 'u1' }]); failed(qc, key, status); return probe(qc, () => useAdminUserData({ reauthModalOpen: false })) }
  it('403 after the list was read takes it down', () => {
    const r = open(403)
    expect(r.users).toBeUndefined()
    expect(r.isError).toBe(true)
  })
  it('502 after the list was read keeps it with a failure line', () => {
    const r = open(502)
    expect(r.users).toEqual([{ id: 'u1' }])
    expect(r.readAgainFailed?.reason).toContain('s502')
  })
})

describe('Dashboard overview', () => {
  const key = ['cluster-overview', 'c1']
  const open = (status: number) => {
    const qc = client(); qc.setQueryData(key, { nodes: 3 }); failed(qc, key, status)
    return probe(qc, () => useDashboardQueries({ selectedResourceType: null, selectedPodStatus: null, isIssuesModalOpen: false, issuesWindowMinutes: null, includeRestartHistory: false, isStorageModalOpen: false, isOptimizationModalOpen: false, optimizationNamespace: 'all', storageActiveTab: 'pvcs', podQuery: { q: '', page: 1 } }))
  }
  it('403 after it was read takes the numbers down and says refused', () => {
    const r = open(403)
    expect(r.overview).toBeUndefined()
    expect(r.isOverviewError).toBe(true)
    expect(r.overviewReadAgainFailed).toBeNull()
  })
  it('502 after it was read keeps the numbers with a failure line', () => {
    const r = open(502)
    expect(r.overview).toEqual({ nodes: 3 })
    expect(r.overviewReadAgainFailed?.reason).toContain('s502')
  })
})

describe('the failure keeps the time it began', () => {
  it('while it goes on, and starts again after a read that worked', () => {
    const first = failureSince(null, true, 1000)
    expect(first).toBe(1000)
    expect(failureSince(first, true, 3000)).toBe(1000)
    expect(failureSince(first, false, 3000)).toBeNull()
    expect(failureSince(null, true, 5000)).toBe(5000)
  })
})
