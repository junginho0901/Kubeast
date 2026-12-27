import { mount } from '@/testing/renderTest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { useResourceGraphLayout } from './useResourceGraphLayout'

// elkjs does not load in the few DOM parts of renderTest: the lines are what is tested, not where they go
vi.mock('elkjs/lib/elk.bundled.js', () => ({ default: class { layout = async (g: unknown) => g } }))

describe('useResourceGraphLayout', () => {
  it('words a policy line to a host network pod apart', async () => {
    const pod = (name: string, hostNetwork?: boolean) => ({ id: `Pod/shop/${name}`, kind: 'Pod', name, namespace: 'shop', status: 'Running', hostNetwork })
    const graphData = {
      nodes: [{ id: 'NetworkPolicy/shop/deny', kind: 'NetworkPolicy', name: 'deny', namespace: 'shop', status: 'Active' }, pod('host', true), pod('web')],
      edges: ['host', 'web'].map(n => ({ source: 'NetworkPolicy/shop/deny', target: `Pod/shop/${n}`, type: 'network_policy' })),
    }
    const input = {
      graphData, kindFilters: new Set(['NetworkPolicy', 'Pod']), edgeTypeFilters: new Set(['network_policy']),
      searchQuery: '', statusFilter: 'all', groupBy: 'none',
    }
    let edges: Array<{ label?: unknown; style?: { strokeDasharray?: string | number } }> = []
    function Probe() {
      edges = useResourceGraphLayout(input as never).edges
      return null
    }
    await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Probe)))
    for (let i = 0; i < 100 && edges.length === 0; i++) await act(() => new Promise<void>(r => setTimeout(r, 20)))
    expect(edges.map(e => e.style?.strokeDasharray).sort()).toEqual(['1 5', '4 4'])
  })
})
