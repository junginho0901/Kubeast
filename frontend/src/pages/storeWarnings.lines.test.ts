import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import NetworkDrops from '@/components/resource-detail/NetworkDrops'
import ServiceInfo from '@/components/resource-detail/ServiceInfo'
import GPUPods from './gpu/GPUPods'
import { useGPUNodesData } from './gpu/gpu-nodes/useGPUNodesData'
import { StorageModal } from './dashboard/modals/StorageModal'

// What a mixed store warns of reaches the drop counts, the Service's backend sums, the GPU pages and what the chat is told.

const said = vi.hoisted(() => 'This store holds several clusters')
type Layer = { data?: Record<string, any> }
const told = vi.hoisted(() => ({ layers: [] as unknown[] }))
const layers = told.layers as Layer[]
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: unknown) => { if (input) told.layers.push(input) } }))
vi.mock('react-i18next', async (importOriginal) => ({ ...(await importOriginal<typeof import('react-i18next')>()), useTranslation: () => ({ t: (k: string, o?: any) => String(o?.defaultValue ?? k), i18n: { language: 'en' } }) }))
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ getQueryData: () => undefined }),
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
    const all = JSON.stringify(queryKey)
    const side = { total: 0, reasons: [], peers: [] }
    const data = all.includes('networkdrops') ? { available: true, incoming: side, outgoing: side, warnings: [said] }
      : all.includes('metrics') ? { available: true, gpus: [], warnings: [said] }
      : all.includes('gpu') ? { gpu_pods: [], gpu_nodes: [], device_plugins: [] }
      : undefined
    return { data, isLoading: false, isFetching: false, isError: false, error: null, errorUpdatedAt: 0, refetch: async () => ({}) }
  },
}))
vi.mock('@/hooks/usePrometheusQuery', () => ({
  useClusterFeatures: () => ({ data: { prometheus: { enabled: true } } }),
  prometheusNotAnswering: () => null,
  usePrometheusQueries: () => ({ available: true, data: {}, failure: null }),
  useServiceBackendUsage: () => ({ available: true, failure: null, data: { available: true, pods: 1, queries: 3, warnings: [said] } }),
}))
vi.mock('@/components/resource-detail/serviceBackend', async (importOriginal) => ({ ...(await importOriginal<object>()), patternFitsOneQuery: () => false }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/hooks/useCanCreate', () => ({ useWritesRefusedIn: () => () => false, useCanCreate: () => false }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'self' }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/hooks/useResourceDetailOverlay', () => ({ useResourceDetailOverlay: () => ({ open: () => {} }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => true }))
vi.mock('@/components/ui/DialogOverlay', () => ({ DialogOverlay: ({ children }: { children: unknown }) => children }))

const noop = () => {}
const inRouter = (el: unknown) => renderToStaticMarkup(createElement(MemoryRouter, null, el as never))
beforeEach(() => { layers.length = 0 })

describe('a metrics store that holds several clusters is said on', () => {
  it('the drop counts', () => {
    expect(renderToStaticMarkup(createElement(NetworkDrops, { kind: 'Pod', namespace: 'shop', name: 'web' }))).toContain(said)
  })

  it('the backend sums of a Service added up by the server', () => {
    const html = inRouter(createElement(ServiceInfo, { name: 'web', namespace: 'shop', describe: {}, rawJson: {} } as never))
    expect(html).toContain(said)
  })

  it('the GPU pods page', () => {
    expect(inRouter(createElement(GPUPods))).toContain(said)
  })

  it('the GPU nodes data', () => {
    let read: string[] | undefined
    inRouter(createElement(() => {
      read = useGPUNodesData({ searchQuery: '', sortKey: null, sortDir: 'asc', currentPage: 1 } as never).metricsWarnings
      return null
    }))
    expect(read).toEqual([said])
  })

  it('what the chat is told of the PVC list', () => {
    renderToStaticMarkup(createElement(StorageModal, {
      open: true, onClose: noop, sortedPVCs: [{ name: 'data', namespace: 'shop', status: 'Bound', usage: { used_bytes: 1, capacity_bytes: 2, percent: 50 }, usage_store_warning: said }],
      sortedPVs: [], pvcStatusCounts: {}, pvStatusCounts: {}, activeTab: 'pvcs', setActiveTab: noop, namespaceFilter: 'all', setNamespaceFilter: noop, namespaces: [],
      isDropdownOpen: false, setIsDropdownOpen: noop, searchQuery: '', setSearchQuery: noop, isLoading: false, storageTopology: undefined,
      isLoadingStorageTopology: false, isStorageTopologyError: false, storageTopologyError: null, listErrors: { pvcs: null, pvs: null },
    } as never))
    expect(JSON.stringify(layers.at(-1)?.data)).toContain(said)
  })
})
