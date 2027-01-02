import { act, createElement } from 'react'
import type { InternalAxiosRequestConfig } from 'axios'
import { describe, expect, it, vi } from 'vitest'

// The pickers keep their own names, apart from the rows the Namespaces screen shows and its watch writes.
vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 20, fit: false }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {}, target: null }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c1' }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/hooks/useCanCreate', () => ({ useCanCreate: () => false }))

import { mount } from '@/testing/renderTest'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { api } from '@/services/api'
import { client } from '@/services/api/client'
import { setCurrentClusterRef } from '@/services/clusterRef'
import { watchMultiplexer } from '@/services/watchMultiplexer'
import Namespaces from '../Namespaces'

// as the list screens ask for it
function Picker() {
  const { data } = useQuery({ queryKey: ['namespaces'], queryFn: () => api.getNamespaces(), staleTime: 30000 })
  return createElement('div', { 'data-testid': 'picker' }, (data ?? []).map((n) => n.name).join(','))
}

describe('the picker after the Namespaces screen saw a namespace go', () => {
  it('no longer has its name, and asks nothing for that', async () => {
    setCurrentClusterRef('c1')
    let listener: ((m: unknown) => void) | undefined
    vi.spyOn(watchMultiplexer, 'subscribe').mockImplementation(async (_msg, l) => {
      listener = l as (m: unknown) => void
      return () => {}
    })
    vi.spyOn(watchMultiplexer, 'unsubscribe').mockImplementation(() => {})
    vi.spyOn(watchMultiplexer, 'onSocketClosed').mockImplementation(() => () => {})
    const asked: string[] = []
    client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
      asked.push((config.params as { names_only?: number }).names_only ? 'names' : 'rows')
      const data = ['alpha', 'beta'].map((name) => ({ name, status: name === 'beta' ? 'Terminating' : 'Active', labels: {} }))
      return { data, status: 200, statusText: 'OK', headers: {}, config }
    }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const tree = (screen: () => unknown) => createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: qc }, createElement(screen as typeof Picker)))

    const mounted = await mount(tree(Picker))
    await mounted.settle()
    await mounted.render(tree(Namespaces))
    await mounted.settle()
    await act(async () => {
      listener!({ type: 'DATA', clusterId: 'c1', path: '/api/v1/namespaces', query: 'watch=1', data: { type: 'DELETED', object: { name: 'beta' } } })
      await new Promise((r) => setTimeout(r, 150))
    })
    await mounted.render(tree(Picker))
    await mounted.settle()

    expect(mounted.find('picker')?.textContent).toBe('alpha')
    expect(asked).toEqual(['names', 'rows'])
    await mounted.unmount()
  })
})
