import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import '@/i18n'

vi.mock('@/hooks/usePrometheusQuery', async (load) => ({
  ...(await load<typeof import('@/hooks/usePrometheusQuery')>()),
  useClusterFeatures: () => ({ data: { prometheus: { enabled: true } } }),
}))

vi.mock('@/hooks/useMetricsNotRead', () => ({ useMetricsNotReadForChat: () => {} }))

import { PrometheusSection } from '@/components/resource-detail/PrometheusMetrics'
import { prometheusReadState } from '@/hooks/usePrometheusQuery'

const render = (read: ReturnType<typeof prometheusReadState>) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(PrometheusSection, { available: true, title: 'T', read, children: 'x' })))

const some = [{ metric: {}, value: 1 }]
const answered = (results: typeof some, more?: number, warnings?: string[]) => ({ data: { available: true, results, more, warnings } })

describe('what a Prometheus section says of its reads', () => {
  it('says there is no series, rather than showing a live title alone', () => {
    expect(render(prometheusReadState([answered([]), answered([])]))).toContain('no series for this object')
    expect(render(prometheusReadState([answered([]), answered(some)]))).not.toContain('no series for this object')
  })

  it('says a query that failed beside ones that answered', () => {
    const html = render(prometheusReadState([answered(some), { error: new Error('boom') }]))
    expect(html).toContain('Part of this could not be read from Prometheus: boom')
    expect(html).not.toContain('no series for this object')
  })

  it('says a partial answer and the series left out', () => {
    const html = render(prometheusReadState([answered(some, 12, ['store x did not answer']), answered(some, 0, ['store x did not answer'])]))
    expect(html.match(/store x did not answer/g)).toHaveLength(1)
    expect(html).toContain('12 more series are not shown')
  })
})
