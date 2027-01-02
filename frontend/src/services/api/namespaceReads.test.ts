import { describe, expect, it, vi } from 'vitest'
import { client } from './client'
import { clusterApi } from './cluster'
import namespacesScreen from '@/pages/Namespaces.tsx?raw'
import dashboardReads from '@/pages/dashboard/hooks/useDashboardQueries.ts?raw'
import { readNamespaceList } from '@/modules/dashboards/ai/queryScope'

// A picker shows names only and says so, so that the server asks the cluster nothing for a grant limited to
// namespaces; the screens that show status, age and labels read the full list and keep it apart.
describe('namespace reads', () => {
  it('asks for names only from a picker, and for the whole rows from a screen that shows them', async () => {
    const get = vi.spyOn(client, 'get').mockResolvedValue({ data: [] })
    await clusterApi.getNamespaces()
    await clusterApi.getNamespaceRows()
    await readNamespaceList({ getQueryData: () => undefined, fetchQuery: ((q: { queryFn: () => unknown }) => q.queryFn()) as never }, 'c1')
    expect(get.mock.calls.map((c) => (c[1] as { params: unknown }).params)).toEqual([
      { force_refresh: false, names_only: 1 }, { force_refresh: false }, { cluster: 'c1', names_only: 1 },
    ])
    get.mockRestore()
  })

  it('keeps the screens\' rows under keys the pickers do not use', () => {
    expect(namespacesScreen.match(/queryKey: \['namespaces', 'rows'\]/g)).toHaveLength(2)
    expect(namespacesScreen).toContain('api.getNamespaceRows()')
    expect(namespacesScreen).not.toContain('api.getNamespaces()')
    expect(dashboardReads).toMatch(/queryKey: \['namespaces', ck\],\s+queryFn: \(\) => api\.getNamespaceRows\(\)/)
  })
})
