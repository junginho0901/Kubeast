import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import '@/i18n'

const node = vi.hoisted(() => ({ read: undefined as unknown }))
vi.mock('@/hooks/usePrometheusQuery', async (load) => ({
  ...(await load<typeof import('@/hooks/usePrometheusQuery')>()),
  useClusterFeatures: () => ({ data: { prometheus: { enabled: true } } }),
  usePrometheusQueries: () => ({ data: {}, available: true, failure: null, failures: {}, read: node.read }),
  usePrometheusRangeQuery: () => ({ data: undefined }),
}))

vi.mock('@/hooks/useMetricsNotRead', () => ({ useMetricsNotReadForChat: () => {} }))

import { PrometheusSection } from '@/components/resource-detail/PrometheusMetrics'
import NodePrometheusMetrics from '@/components/resource-detail/node-info/NodePrometheusMetrics'
import { PrometheusClusterMetrics } from '@/pages/dashboard/PrometheusClusterMetrics'
import { prometheusReadState } from '@/hooks/usePrometheusQuery'

const render = (read: ReturnType<typeof prometheusReadState>) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(PrometheusSection, { available: true, title: 'T', read, children: 'x' })))

const some = [{ metric: {}, value: 1 }]
const answered = (results: typeof some, more?: number, warnings?: string[]) => ({ data: { available: true, results, more, warnings } })

describe('what a Prometheus section says of its reads', () => {
  it('says there is no series, rather than showing a live title alone', () => {
    expect(render(prometheusReadState([answered([]), answered([])]))).toContain('has no series for this object. It may not be running')
    expect(render(prometheusReadState([answered([]), answered(some)]))).not.toContain('has no series for this object. It may not be running')
  })

  it('says a query that failed beside ones that answered', () => {
    const html = render(prometheusReadState([answered(some), { error: new Error('boom') }]))
    expect(html).toContain('Part of this could not be read from Prometheus: boom')
    expect(html).not.toContain('has no series for this object. It may not be running')
  })

  it('says a partial answer and the series left out', () => {
    const html = render(prometheusReadState([answered(some, 12, ['store x did not answer']), answered(some, 0, ['store x did not answer'])]))
    expect(html.match(/store x did not answer/g)).toHaveLength(1)
    expect(html).toContain('12 more series are not shown')
  })
})

describe('the screens that show what a read leaves to be said', () => {
  const old = { data: { available: true, results: some }, error: new Error('boom') }

  it('the node drawer passes its reads on', () => {
    node.read = prometheusReadState([old])
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(NodePrometheusMetrics, { name: 'n1', tr: (_: string, fallback: string) => fallback })))
    expect(html).toContain('Part of this could not be read from Prometheus: boom')
  })

  it('the overview says why beside the numbers it read before, when every query or only one now fails', () => {
    for (const reads of [[old, old], [answered(some), old]]) {
      const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
        createElement(PrometheusClusterMetrics, { title: 'T', cpu: 12, memory: 40, disk: 5, podCount: 3, podCapacity: null, failures: { pod_capacity: new Error('boom') }, read: prometheusReadState(reads) })))
      expect(html).toContain('Part of this could not be read from Prometheus: boom')
    }
  })
})
