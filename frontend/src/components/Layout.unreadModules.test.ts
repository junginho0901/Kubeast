import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import Layout from './Layout'
import ConfirmProvider from './ConfirmProvider'
import { PageContextProvider } from './PageContextProvider'
import { ClusterProvider } from '@/contexts/ClusterProvider'

// The sidebar's line for a features read that failed: said for a real failure, not where there is no cluster to reach
// or the read was refused, which the page says itself.

function draw(status: number, clusters: string[]): boolean {
  // the failure is drawn as it stands, not asked again on the first draw (moduleOnUnread.test.ts counts the reads)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
  client.setQueryData(['me'], {
    id: 'u1', name: 'u1', role: { id: 2, name: 'Member', permissions: [] }, created_at: '', updated_at: '',
    permissions_matrix: { self: ['resource.objects.read'], default: ['resource.objects.read'] },
  })
  client.setQueryData(['clusters-accessible'], clusters.map((id) => ({ id, display_name: id })))
  for (const cluster of ['self', 'default', '']) {
    const q = client.getQueryCache().build(client, { queryKey: ['cluster-features', cluster] })
    const error = Object.assign(new Error(String(status)), { response: { status, data: { detail: 'no answer' } } })
    q.setState({ ...q.state, status: 'error', error, errorUpdatedAt: 1, errorUpdateCount: 1, fetchFailureCount: 1 })
  }
  const html = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/?cluster=self'] },
    createElement(QueryClientProvider, { client },
      createElement(PageContextProvider, null, createElement(ConfirmProvider, null,
        createElement(ClusterProvider, null,
          createElement(Routes, null, createElement(Route, { path: '/', element: createElement(Layout) }))))))))
  return html.includes('data-testid="modules-unread"')
}

describe('the sidebar while the features cannot be read', () => {
  it('says it for a failed read, and not with no cluster or on a refusal', () => {
    expect([draw(503, ['self']), draw(503, []), draw(403, ['self']), draw(403, [])]).toEqual([true, false, false, false])
  })
})
