import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import '@/i18n'
import ClusterAccessSection from './ClusterAccessSection'

const KEY = ['access-requests', 'config']

function render(setUp: (qc: QueryClient) => void): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
  setUp(qc)
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(ClusterAccessSection, { me: undefined })))
}

describe('the Cluster access section whose setting could not be read', () => {
  it('says so instead of leaving the section out', () => {
    const html = render((qc) => {
      const q = qc.getQueryCache().build(qc, { queryKey: KEY })
      const error = Object.assign(new Error('HTTP 500'), { response: { status: 500, data: { detail: 'broken' } } })
      q.setState({ ...q.state, status: 'error', error, errorUpdatedAt: Date.now(), errorUpdateCount: 1 })
    })
    expect(html).toContain('data-testid="cluster-access-config-failed"')
  })

  it('stays out where access requests are off', () => {
    expect(render((qc) => qc.setQueryData(KEY, { enabled: false }))).not.toContain('account-cluster-access')
  })
})
