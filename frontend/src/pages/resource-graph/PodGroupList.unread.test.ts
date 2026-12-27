import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { PodGroupList } from './PodGroupList'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: ({ children }: { children: unknown }) => createElement('div', null, children as never) }))

const group = { id: 'g', kind: 'Pod', name: 'web', namespace: 'shop', ownerKind: 'Deployment', ownerName: 'web', count: 30, members: [] }

describe('the Pod list of a graph group', () => {
  it('counts nothing, not 0, when its read failed', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
    const q = client.getQueryCache().build(client, { queryKey: ['resource-graph-group', 'shop', 'Deployment/web', undefined, '', 1] })
    q.setState({ ...q.state, status: 'error', error: new Error('down'), errorUpdatedAt: Date.now(), fetchFailureCount: 1 })
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(PodGroupList, { group, onClose: () => {}, onExpand: () => {}, onOpen: () => {} } as never)))
    expect(html).toContain('common.paginationNotCounted')
    expect(html).not.toContain('common.paginationEmpty')
  })
})
