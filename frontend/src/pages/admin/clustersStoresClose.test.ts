import { createElement, act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/pages/admin/ClusterStores', () => ({
  default: (p: { cluster: { id: string }; onClose: () => void }) => createElement('button', { 'data-testid': 'stores-window', 'data-cluster': p.cluster.id, onClick: p.onClose }),
}))
vi.mock('@/pages/admin/RegisterClusterDialog', () => ({
  default: (p: { onRegistered: (name: string, id?: string) => void }) => createElement('button', {
    'data-testid': 'fake-registered-cli', onClick: () => p.onRegistered('three', 'c3'),
  }),
}))
vi.mock('@/pages/admin/ClusterCheck', () => ({
  default: (p: { cluster: { id: string } }) => createElement('div', { 'data-testid': 'check-window', 'data-cluster': p.cluster.id }),
}))
const clustersApiMock = vi.hoisted(() => ({ listClusters: vi.fn() }))
vi.mock('@/services/api/clusters', async (original) => {
  const real = await original<typeof import('@/services/api/clusters')>()
  return { ...real, clustersApi: { ...real.clustersApi, ...clustersApiMock } }
})
vi.mock('@/hooks/useAdaptiveTable', () => ({
  useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10 }),
}))

import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mount, type Mounted } from '@/testing/renderTest'
import { ClusterProvider } from '@/contexts/ClusterProvider'
import type { ClusterFeatures } from '@/services/api'
import { PageContextProvider } from '@/components/PageContextProvider'
import AdminClusters from '@/pages/admin/Clusters'

// The Stores window the Data sources line opens is closed by its own button: the address then has no #stores (the search
// stays) and the window is gone; a #stores that came while the page was open was a history entry, so closing goes back
// over it and one more Back leaves the page; a #stores that was the entry itself is replaced. Taking #stores out of the
// address by Back closes the window too.

let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null })

// the address as it stands, and a Back and a push of #stores
function Probe() {
  const at = useLocation()
  const go = useNavigate()
  return createElement('div', null,
    createElement('span', { 'data-testid': 'at' }, `${at.pathname}${at.search}${at.hash}`),
    createElement('button', { 'data-testid': 'back', onClick: () => go(-1) }),
    createElement('button', { 'data-testid': 'stores-button', onClick: () => go('/admin/clusters?cluster=c2&stores=c1') }),
    createElement('button', { 'data-testid': 'menu', onClick: () => go({ pathname: at.pathname, search: at.search, hash: '#stores' }) }))
}

async function page(entries: string[], index: number, permissions?: string[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const clusters = [{ id: 'c1', display_name: 'one' }, { id: 'c2', display_name: 'two' }]
  clustersApiMock.listClusters.mockReset()
  // what the page reads again after a registration holds the new cluster
  clustersApiMock.listClusters.mockResolvedValue([...clusters, { id: 'c3', display_name: 'three' }])
  qc.setQueryData(['clusters-accessible'], clusters)
  qc.setQueryData(['clusters-all'], clusters)
  if (permissions) qc.setQueryData(['me'], { permissions_matrix: { '*': permissions } })
  qc.setQueryData(['cluster-features', 'c2'], { prometheus: { enabled: true }, modules: { enabled: ['console', 'dashboards'] } } satisfies ClusterFeatures)
  mounted = await mount(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: entries, initialIndex: index },
    createElement(ClusterProvider, null, createElement(PageContextProvider, null, createElement(AdminClusters), createElement(Probe))))))
  await mounted.settle()
  return mounted
}
const at = (m: Mounted) => m.find('at')?.textContent
const press = async (m: Mounted, id: string) => { await m.click(m.find(id)); await m.settle() }
const hold = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 10)) }) }

describe('closing the Stores window the Data sources line opened', () => {
  it('opens the cluster ?stores names, not the chosen one, and takes it out on close', async () => {
    const m = await page(['/admin/clusters?cluster=c2&stores=c1'], 0)
    expect(m.find('stores-window')?.attributes['data-cluster']).toBe('c1')
    await press(m, 'stores-window')
    await hold()
    expect(at(m)).toBe('/admin/clusters?cluster=c2')
    expect(m.find('stores-window')).toBeNull()
  })

  it('goes back to the screen that pushed ?stores', async () => {
    const m = await page(['/dashboards', '/admin/data-sources?cluster=c2'], 1)
    await press(m, 'stores-button')
    expect(m.find('stores-window')?.attributes['data-cluster']).toBe('c1')
    await press(m, 'stores-window')
    await hold()
    expect(at(m)).toBe('/admin/data-sources?cluster=c2')
  })

  it('draws the list alone for a ?stores the list lacks', async () => {
    const m = await page(['/admin/clusters?cluster=c2&stores=gone#stores'], 0)
    expect(m.find('stores-window')).toBeNull()
  })

  it('takes #stores out of the address, keeps the search, and the window does not come back', async () => {
    const m = await page(['/dashboards', '/admin/clusters?cluster=c2#stores'], 1)
    expect(m.find('stores-window')?.attributes['data-cluster']).toBe('c2')
    await press(m, 'stores-window')
    await hold()
    expect(at(m)).toBe('/admin/clusters?cluster=c2')
    expect(m.find('stores-window')).toBeNull()
    // the entry was replaced, so one Back leaves the page
    await press(m, 'back')
    expect(at(m)).toBe('/dashboards')
  })

  it('goes back over a #stores pushed while the page was open, so one more Back leaves the page', async () => {
    const m = await page(['/dashboards', '/admin/clusters?cluster=c2'], 1)
    expect(m.find('stores-window')).toBeNull()
    await press(m, 'menu')
    expect(at(m)).toBe('/admin/clusters?cluster=c2#stores')
    expect(m.find('stores-window')).not.toBeNull()
    await press(m, 'stores-window')
    expect(at(m)).toBe('/admin/clusters?cluster=c2')
    expect(m.find('stores-window')).toBeNull()
    await press(m, 'back')
    expect(at(m)).toBe('/dashboards')
  })

  it('closes with Back too: the address without #stores has no window', async () => {
    const m = await page(['/admin/clusters?cluster=c2', '/admin/clusters?cluster=c2#stores'], 1)
    expect(m.find('stores-window')).not.toBeNull()
    await press(m, 'back')
    expect(at(m)).toBe('/admin/clusters?cluster=c2')
    expect(m.find('stores-window')).toBeNull()
  })
})

describe('the connection check after a cluster is registered from the CLI tab', () => {
  it('opens for the new cluster once the list holds it, for a person who may run Check', async () => {
    const m = await page(['/admin/clusters?cluster=c2'], 0, ['admin.clusters.list', 'admin.clusters.create'])
    await press(m, 'register-cluster-btn')
    expect(m.find('check-window')).toBeNull()
    await press(m, 'fake-registered-cli')
    await hold()
    await m.settle()
    expect(m.find('fake-registered-cli')).toBeNull()
    expect(m.find('check-window')?.attributes['data-cluster']).toBe('c3')
  })

  it('is not offered to a person who may not register: the Register button is not there (clustersWriteButtons.test.ts)', async () => {
    const m = await page(['/admin/clusters?cluster=c2'], 0, ['admin.clusters.list'])
    expect(m.find('register-cluster-btn')).toBeNull()
  })
})
