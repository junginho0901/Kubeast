import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { RealtimeMetricsSection } from './gpu/gpu-dashboard/RealtimeMetricsSection'
import GPUNodesRealtimeMetrics from './gpu/gpu-nodes/GPUNodesRealtimeMetrics'
import { GPUPodsTable } from './gpu/gpupods/GPUPodsTable'
import { StorageModal } from './dashboard/modals/StorageModal'
import { HPAScalingHistory } from '@/components/resource-detail/HPAInfo'
import { SourceNotes } from '@/modules/dashboards/panels/graphNotes'
import { readCalls } from '@/modules/dashboards/panels/consoleReads'
import { readAppMap } from '@/modules/dashboards/appMap/appMapRead'

// The screens whose numbers come from a store that several clusters are mixed in say so, as the other Prometheus reads do.

const said = vi.hoisted(() => 'This store holds several clusters')
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/hooks/useCanCreate', () => ({ useWritesRefusedIn: () => () => false }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: unknown }) => children }))
vi.mock('@/hooks/usePrometheusQuery', () => ({
  useClusterFeatures: () => ({ data: undefined }),
  prometheusNotAnswering: () => null,
  usePrometheusRangeQuery: () => ({ data: { available: true, results: [], warnings: [said] }, error: null }),
}))
vi.mock('@/services/api/client', () => ({
  client: { get: async () => ({ data: { calls: { available: true, sources: [], edges: [], warnings: [said] } } }) },
}))

const tr = (_k: string, fallback: string) => fallback
const wrap = (el: unknown) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: new QueryClient() }, el as never)))
const noop = () => {}

describe('a metrics store that holds several clusters is said on', () => {
  it('the GPU dashboard card', () => {
    const metrics = { available: true, gpus: [], warnings: [said] }
    expect(wrap(createElement(RealtimeMetricsSection, { metricsAvailable: true, metrics: metrics as never, gpusByHost: new Map(), gpuPodKeys: new Set<string>(), tr }))).toContain(said)
  })

  it('the GPU nodes card', () => {
    const gpusByHost = new Map([['n1', [{ uuid: 'GPU-1', gpu: '0', hostname: 'n1' }]]])
    expect(wrap(createElement(GPUNodesRealtimeMetrics, { gpusByHost: gpusByHost as never, warnings: [said] }))).toContain(said)
  })

  it('the GPU pods table', () => {
    const ref = { current: null }
    const html = wrap(createElement(GPUPodsTable, {
      pagedPods: [], sortedPodsLength: 0, isLoading: false, metricsAvailable: true, storeWarnings: [said], podMetricsMap: new Map(), showCharts: false,
      sortKey: null, setSortKey: noop, sortDir: 'asc', setSortDir: noop, currentPage: 1, setCurrentPage: noop, totalPages: 1, rowsPerPage: 10,
      tableContainerRef: ref, tableBodyRef: ref, theadRef: ref, firstRowRef: ref, openDetail: noop, tr,
    } as never))
    expect(html).toContain(said)
  })

  it('the PVC list', () => {
    const html = wrap(createElement(StorageModal, {
      open: true, onClose: noop, sortedPVCs: [{ name: 'data', namespace: 'shop', status: 'Bound', usage: { used_bytes: 1, capacity_bytes: 2, percent: 50 }, usage_store_warning: said }],
      sortedPVs: [], pvcStatusCounts: {}, pvStatusCounts: {}, activeTab: 'pvcs', setActiveTab: noop, namespaceFilter: 'all', setNamespaceFilter: noop, namespaces: [],
      isDropdownOpen: false, setIsDropdownOpen: noop, searchQuery: '', setSearchQuery: noop, isLoading: false, storageTopology: undefined,
      isLoadingStorageTopology: false, isStorageTopologyError: false, storageTopologyError: null, listErrors: { pvcs: null, pvs: null },
    } as never))
    expect(html).toContain(said)
  })

  it('the HPA scaling history', () => {
    expect(wrap(createElement(HPAScalingHistory, { name: 'web', namespace: 'shop' }))).toContain(said)
  })

  it('the call graph, from the answer both reads keep', async () => {
    const window = { start: '2026-12-27T00:00:00Z', end: '2026-12-27T01:00:00Z' }
    const calls = await readCalls('c1', 'shop', window)
    expect(calls?.warnings).toEqual([said])
    expect((await readAppMap('c1', 'shop', window)).calls?.warnings).toEqual([said])
    expect(wrap(createElement(SourceNotes, { calls: calls! }))).toContain(said)
  })
})
