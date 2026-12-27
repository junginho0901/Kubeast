import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

const grant = vi.hoisted(() => ({ namespaces: null as string[] | null }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterSettled: () => true }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, permissions: {}, namespacesOn: () => grant.namespaces }) }))

import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { useObsSources } from './useObsSources'

const read = () => {
  let got!: ReturnType<typeof useObsSources>
  const Probe = () => {
    got = useObsSources('c', { enabled: false })
    return null
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Probe)))
  return got
}

describe('the sources say whether the grant is limited to namespaces', () => {
  it('for any store, not only a metrics one', () => {
    grant.namespaces = ['a']
    expect(read().grantLimited).toBe(true)
    grant.namespaces = null
    expect(read().grantLimited).toBe(false)
  })
})
