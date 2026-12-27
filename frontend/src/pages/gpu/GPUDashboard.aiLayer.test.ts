import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import en from '@/i18n/locales/en.json'

// What the GPU Dashboard tells the floating chat when its first read was refused or did not answer.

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

const failed = (status: number, detail: string) => ({
  data: undefined, isLoading: false, isError: true, refetch: () => {}, allocationRate: 0, metrics: undefined,
  error: Object.assign(new Error(detail), { response: { status, data: { detail } } }),
})
const render = () => ({ html: renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(GPUDashboard))), layer: layers[layers.length - 1] })

describe('GPU Dashboard, told to the floating chat', () => {
  it('says a read that did not answer failed, with its reason', () => {
    read.state = failed(502, 'the cluster did not answer')
    const { html, layer } = render()
    expect(html).toContain('data-testid="gpu-dashboard-failed"')
    expect(layer?.data?.failed).toEqual({ status: 502, reason: 'the cluster did not answer' })
  })
  it('says a refused read was refused', () => {
    read.state = failed(403, 'forbidden')
    const { html, layer } = render()
    expect(html).toContain('data-testid="gpu-dashboard-forbidden"')
    expect(layer?.data?.refused).toBe('forbidden')
  })
  it('sends nothing while the first read is on its way', () => {
    read.state = { data: undefined, isLoading: true, isError: false, error: null, refetch: () => {}, allocationRate: 0 }
    render()
    expect(layers).toEqual([])
  })
})

describe('GPU Dashboard read again after it was read', () => {
  const HELD = {
    total_gpu_capacity: 2, total_gpu_allocatable: 2, total_gpu_used: 1, total_gpu_waiting: 0, gpu_pods: [], device_plugins: [], mig_enabled: false, time_slicing_enabled: false, time_slicing_config: null,
    gpu_nodes: [{ name: 'n1', gpu_capacity: 2, gpu_allocatable: 2, gpu_used: 1, status: 'Ready' }],
  }
  const held = (status: number, detail: string) => ({ ...failed(status, detail), data: HELD, errorUpdatedAt: 1 })
  it('keeps the values and says the refresh failed when a read that did not answer comes after a good one', () => {
    // the data hook (heldRead) keeps the values and hands over the failure of the read again
    read.state = { ...held(502, 'the cluster did not answer'), readAgainFailed: { reason: 'the cluster did not answer', at: '2026-12-01T00:00:00Z' } }
    const { html, layer } = render()
    expect(html).toContain('GPU Dashboard')
    expect(html).toContain('data-testid="refresh-failed"')
    expect(html).toContain('the cluster did not answer')
    expect(html).not.toContain('gpu-dashboard-failed')
    expect(layer?.summary).toContain('GPU 1/2 allocated')
  })
  it('tells what the metrics store warns of', () => {
    read.state = { ...held(200, ''), isError: false, error: null, metrics: { available: true, gpus: [], warnings: ['This store holds several clusters'] } }
    expect(render().layer?.data?.cluster_gpu?.store_warnings).toEqual(['This store holds several clusters'])
  })
  it('shows only the refusal when a later read is refused', () => {
    read.state = held(403, 'forbidden')
    const { html, layer } = render()
    expect(html).toContain('data-testid="gpu-dashboard-forbidden"')
    expect(layer?.data?.refused).toBe('forbidden')
  })
})

