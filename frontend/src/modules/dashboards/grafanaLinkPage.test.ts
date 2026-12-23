import { afterEach, describe, expect, it, vi } from 'vitest'

// /dashboards/grafana/:uid asks the list for the dashboard imported with that uid and goes on to it with the link's query,
// or says there is none. The page runs in react-dom with the DOM parts of renderTest.ts.

type Row = { id: string; title: string; scope: { cluster: string }; updated_at: string }
const seen = vi.hoisted(() => ({ asked: [] as string[], items: [] as Row[], cluster: 'c1' }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: seen.cluster }) }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('./api', () => ({ dashboardsApi: { list: async (p: { uid?: string }) => { seen.asked.push(p.uid ?? ''); return { items: seen.items, total: seen.items.length, more: false } } } }))

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import GrafanaLinkPage from './GrafanaLinkPage'

const ID = '123e4567-e89b-12d3-a456-426614174000'
const ID2 = '123e4567-e89b-12d3-a456-426614174002'
const row = (id: string, cluster: string): Row => ({ id, title: `board on ${cluster}`, scope: { cluster }, updated_at: '2026-12-01T00:00:00Z' })
let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.asked = []
  seen.items = []
  seen.cluster = 'c1'
})

async function open(at: string) {
  const router = createMemoryRouter([
    { path: '/dashboards/grafana/:uid', element: createElement(GrafanaLinkPage) },
    { path: '/dashboards/:id', element: createElement('p', null, 'the dashboard') },
  ], { initialEntries: [at] })
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(RouterProvider, { router })))
  await mounted.settle()
  return { router, m: mounted }
}

describe('the page a link to a Grafana dashboard leads to', () => {
  it('goes on to the dashboard imported with the uid, with the link\'s query', async () => {
    seen.items = [row(ID, 'c1')]
    const { router } = await open('/dashboards/grafana/abc?var-ns=a&from=now-1h')
    expect(seen.asked).toEqual(['abc'])
    expect(router.state.location.pathname).toBe(`/dashboards/${ID}`)
    expect(router.state.location.search).toBe('?var-ns=a&from=now-1h')
  })

  it('goes on to the one of the cluster the person is on when several have the uid', async () => {
    seen.items = [row(ID2, 'c2'), row(ID, 'c1')]
    const { router } = await open('/dashboards/grafana/abc')
    expect(router.state.location.pathname).toBe(`/dashboards/${ID}`)
  })

  it('lets the person choose when several of the cluster, or several and none of the cluster, have the uid', async () => {
    seen.items = [row(ID, 'c2'), row(ID2, 'c3')]
    const { router, m } = await open('/dashboards/grafana/abc')
    expect(router.state.location.pathname).toBe('/dashboards/grafana/abc')
    expect(m.find('dashboard-grafana-link-choose')).not.toBeNull()
    expect(m.findAll((n) => n.attributes['data-testid'] === 'dashboard-grafana-link-choice')).toHaveLength(2)
    expect(m.text()).toContain('c3')
  })

  it('says so when none is found', async () => {
    const { router, m } = await open('/dashboards/grafana/nobody')
    expect(router.state.location.pathname).toBe('/dashboards/grafana/nobody')
    expect(m.find('dashboard-grafana-link-missing')).not.toBeNull()
  })
})
