import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'

// DRA devices held from a pool no ResourceSlice publishes: said on the GPU Dashboard and to the floating chat.

type Layer = { source?: string; summary?: string; data?: Record<string, any> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input && (input.source ?? 'base') === 'base') layers.push(input) } }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
const read = vi.hoisted(() => ({ state: {} as Record<string, unknown> }))
vi.mock('./gpu-dashboard/useGPUDashboardData', () => ({ useGPUDashboardData: () => read.state }))
vi.mock('./gpu-dashboard/SummaryCardsRow', () => ({ SummaryCardsRow: () => null }))
vi.mock('./gpu-dashboard/RealtimeMetricsSection', () => ({ RealtimeMetricsSection: () => null }))
vi.mock('./gpu-dashboard/NodeAllocationSection', () => ({ NodeAllocationSection: () => null }))
vi.mock('./gpu-dashboard/DistributionsSection', () => ({ DistributionsSection: () => null }))
vi.mock('./gpu-dashboard/RecentPodsSection', () => ({ RecentPodsSection: () => null }))
import GPUDashboard from './GPUDashboard'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})
beforeEach(() => { layers.length = 0 })

const BASE = {
  total_gpu_capacity: 2, total_gpu_allocatable: 2, total_gpu_used: 0, total_gpu_waiting: 0, gpu_pods: [], device_plugins: [], mig_enabled: false, time_slicing_enabled: false, time_slicing_config: null,
  gpu_nodes: [{ name: 'n1', gpu_capacity: 2, gpu_allocatable: 2, gpu_used: 0, status: 'Ready' }],
}
const NONE = { ...BASE, total_gpu_capacity: 0, total_gpu_allocatable: 0, gpu_nodes: [] }
const gone = { total: 2, unpublished: [{ driver: 'gpu.example.com', pool: 'n1', devices: 1 }] }
const render = (data: Record<string, unknown>) => {
  read.state = { data, isLoading: false, isError: false, error: null, refetch: () => {}, allocationRate: 0, metrics: undefined, devicePlugins: [], nodeAllocation: [], modelDistribution: [], podStatusDist: [], recentPods: [], gpusByHost: new Map() }
  return { html: renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(GPUDashboard))), layer: layers[layers.length - 1] }
}

describe('GPU Dashboard, DRA pools no ResourceSlice publishes', () => {
  it.each([['with GPUs', BASE], ['with none counted', NONE]])('says them on the screen and to the chat, %s', (_, data) => {
    const { html, layer } = render({ ...data, dra_publication: gone })
    expect(html).toContain('data-testid="gpu-dra-publication"')
    expect(html).toContain('gpu.example.com/n1')
    expect(html).toContain('1 more')
    // not only the driver: the kubelet deletes a node's slices when it starts, with the driver running
    expect(html).toContain('kubelet restarts')
    expect(String(layer?.data?.interpretations)).toContain('kubelet just restarted')
    // the ⚠️ in front of the GPU numbers says what it is for: the driver may not be a GPU's
    expect(layer?.summary).toMatch(/^⚠️ .*DRA pools no ResourceSlice publishes \(any DRA driver's\): 2$/)
    expect(layer?.data?.dra_publication).toEqual(gone)
  })
  it('says the ResourceSlices were not read', () => {
    const { html, layer } = render({ ...BASE, dra_publication: { not_read: true } })
    expect(html).toContain('ResourceSlices were not read')
    expect(layer?.data?.dra_publication).toEqual({ not_read: true })
  })
  it('adds nothing without them', () => {
    const { html, layer } = render(BASE)
    expect(html).not.toContain('gpu-dra-publication')
    expect(layer?.data).not.toHaveProperty('dra_publication')
  })
})
