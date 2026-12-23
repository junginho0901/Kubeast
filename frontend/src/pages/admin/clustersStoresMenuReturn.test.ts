import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/pages/admin/ClusterStores', () => ({
  default: (p: { cluster: { id: string }; onClose: () => void }) => createElement('button', { 'data-testid': 'stores-window', 'data-cluster': p.cluster.id, onClick: p.onClose }),
}))
vi.mock('@/pages/admin/RegisterClusterDialog', () => ({ default: () => null }))
vi.mock('@/pages/admin/ClusterCheck', () => ({ default: () => null }))
const clustersApiMock = vi.hoisted(() => ({ listClusters: vi.fn() }))
vi.mock('@/services/api/clusters', async (original) => {
  const real = await original<typeof import('@/services/api/clusters')>()
  return { ...real, clustersApi: { ...real.clustersApi, ...clustersApiMock } }
})
vi.mock('@/hooks/useAdaptiveTable', () => ({
  useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10 }),
}))

import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mount, type Mounted } from '@/testing/renderTest'
import { ClusterProvider } from '@/contexts/ClusterProvider'
import type { ClusterFeatures } from '@/services/api'
import { PageContextProvider } from '@/components/PageContextProvider'
import AdminClusters from '@/pages/admin/Clusters'

// The Data sources line pushes /admin/clusters#stores from whichever screen it is pressed on. Closing the window goes
// back to that screen (not to the Admin clusters list), and pressing the line again opens the window again; each
// open and close leaves no entry behind, so one Back after two rounds goes where it went before the first.

let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null })

function Probe() {
  const at = useLocation()
  const go = useNavigate()
  return createElement('div', null,
    createElement('span', { 'data-testid': 'at' }, `${at.pathname}${at.search}${at.hash}`),
    createElement('button', { 'data-testid': 'back', onClick: () => go(-1) }),
    // the menu line: the same address the Data sources item links to
    createElement('button', { 'data-testid': 'line', onClick: () => go('/admin/clusters?cluster=c2#stores') }))
}

async function page(entries: string[], index: number) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const clusters = [{ id: 'c1', display_name: 'one' }, { id: 'c2', display_name: 'two' }]
  clustersApiMock.listClusters.mockReset()
  clustersApiMock.listClusters.mockResolvedValue(clusters)
  qc.setQueryData(['clusters-accessible'], clusters)
  qc.setQueryData(['clusters-all'], clusters)
  qc.setQueryData(['cluster-features', 'c2'], { prometheus: { enabled: true }, modules: { enabled: ['console', 'dashboards'] } } satisfies ClusterFeatures)
  mounted = await mount(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: entries, initialIndex: index },
    createElement(ClusterProvider, null, createElement(PageContextProvider, null,
      createElement(Routes, null,
        createElement(Route, { path: '/admin/clusters', element: createElement(AdminClusters) }),
        createElement(Route, { path: '*', element: createElement('div', { 'data-testid': 'other' }) })),
      createElement(Probe))))))
  await mounted.settle()
  return mounted
}
const at = (m: Mounted) => m.find('at')?.textContent
const press = async (m: Mounted, id: string) => { await m.click(m.find(id)); await m.settle() }

describe('the Data sources line from another screen', () => {
  it('opens the window every time, and closing returns to the screen it was pressed on', async () => {
    const m = await page(['/start?cluster=c2', '/dashboards?cluster=c2'], 1)
    for (let round = 0; round < 2; round++) {
      await press(m, 'line')
      expect(at(m), `round ${round}`).toBe('/admin/clusters?cluster=c2#stores')
      expect(m.find('stores-window'), `round ${round}`).not.toBeNull()
      await press(m, 'stores-window')
      expect(at(m), `round ${round}`).toBe('/dashboards?cluster=c2')
      expect(m.find('stores-window')).toBeNull()
    }
    await press(m, 'back')
    expect(at(m)).toBe('/start?cluster=c2')
  })
})
