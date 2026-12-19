import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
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
    expect(html).toContain('data-testid="gpu-dashboard-error"')
    expect(layer?.data?.dashboard_failed).toEqual({ status: 502, reason: 'the cluster did not answer' })
  })
  it('says a refused read was refused', () => {
    read.state = failed(403, 'forbidden')
    const { html, layer } = render()
    expect(html).toContain('data-testid="gpu-dashboard-forbidden"')
    expect(layer?.data?.dashboard_refused).toBe('forbidden')
  })
  it('sends nothing while the first read is on its way', () => {
    read.state = { data: undefined, isLoading: true, isError: false, error: null, refetch: () => {}, allocationRate: 0 }
    render()
    expect(layers).toEqual([])
  })
})
