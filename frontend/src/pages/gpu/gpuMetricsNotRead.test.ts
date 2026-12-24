import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RealtimeMetricsSection } from './gpu-dashboard/RealtimeMetricsSection'
import GPUNodesRealtimeMetrics from './gpu-nodes/GPUNodesRealtimeMetrics'
import { GPUPodsTable } from './gpupods/GPUPodsTable'
import { PrometheusSection } from '@/components/resource-detail/PrometheusMetrics'

// Prometheus set but not answering: the GPU screens and the drawer's section say so, and the floating chat is told the same words.

type Layer = { source?: string; summary?: string; data?: Record<string, any> }
const layers: Layer[] = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: Layer | null) => { if (input) layers.push(input) } }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }) }))
vi.mock('react-i18next', async (importOriginal) => {
  const real = await importOriginal<typeof import('react-i18next')>()
  return { ...real, useTranslation: () => ({ t: (_k: string, o?: any) => String(o?.defaultValue ?? _k).replace(/\{\{(\w+)\}\}/g, (_m, n) => String(o?.[n] ?? '')), i18n: { language: 'en' } }) }
})
beforeEach(() => { layers.length = 0 })

const tr = (_k: string, fallback: string, o?: Record<string, any>) => fallback.replace(/\{\{(\w+)\}\}/g, (_m, n) => String(o?.[n] ?? ''))
const down = { response: { status: 503, data: { detail: 'prometheus down' } }, message: 'x' }
const notRead = () => layers.filter((l) => l.source === 'MetricsNotRead')
const wrap = (el: unknown) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: new QueryClient() }, el as never)))

describe('Prometheus did not answer, told to the chat', () => {
  it('the GPU dashboard card', () => {
    const html = wrap(createElement(RealtimeMetricsSection, { metricsAvailable: false, metricsFailure: down, metrics: undefined, gpusByHost: new Map(), gpuPodKeys: new Set<string>(), tr }))
    expect(html).toContain('gpu-realtime-not-answering')
    expect(notRead().at(-1)?.summary).toContain('Prometheus did not answer')
    expect(notRead().at(-1)?.data).toMatchObject({ prometheus_not_answering: expect.stringContaining('prometheus down') })
  })

  it('the GPU nodes card', () => {
    const html = wrap(createElement(GPUNodesRealtimeMetrics, { gpusByHost: new Map(), metricsFailure: down }))
    expect(html).toContain('gpu-realtime-not-answering')
    expect(notRead().at(-1)?.data).toMatchObject({ prometheus_not_answering: expect.stringContaining('prometheus down') })
  })

  it('the GPU pods table header', () => {
    const noop = () => {}
    const ref = { current: null }
    const html = wrap(createElement(GPUPodsTable, {
      pagedPods: [], sortedPodsLength: 0, isLoading: false, metricsAvailable: false, metricsFailure: down, podMetricsMap: new Map(), showCharts: false,
      sortKey: null, setSortKey: noop, sortDir: 'asc', setSortDir: noop, currentPage: 1, setCurrentPage: noop, totalPages: 1, rowsPerPage: 10,
      tableContainerRef: ref, tableBodyRef: ref, theadRef: ref, firstRowRef: ref, openDetail: noop, tr,
    } as never))
    expect(html).toContain('gpu-pods-metrics-not-answering')
    expect(notRead().at(-1)?.data).toMatchObject({ prometheus_not_answering: expect.stringContaining('prometheus down') })
  })

  it('a drawer section', () => {
    const html = wrap(createElement(PrometheusSection, { available: false, title: 'Real-time resource usage', failure: down, children: 'x' }))
    expect(html).toContain('prometheus-not-answering')
    expect(notRead().at(-1)?.summary).toContain('Real-time resource usage')
    expect(notRead().at(-1)?.data).toMatchObject({ prometheus_not_answering: expect.stringContaining('prometheus down') })
  })

  it('nothing is told while Prometheus answers', () => {
    wrap(createElement(PrometheusSection, { available: true, title: 'T', children: 'x' }))
    expect(notRead()).toHaveLength(0)
  })
})
