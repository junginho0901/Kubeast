import { afterEach, describe, expect, it, vi } from 'vitest'

// What the Explore page draws once a run is on screen (the address names a query, so the page runs it): the "alert rules using
// this metric" button follows the grant's namespace limit, and the size line under Run shows the samples the store said it read of
// a run that asked for the whole range. The page runs in react-dom with a few DOM parts (renderTest.ts); the read is replaced.

const state = vi.hoisted(() => ({
  read: { loading: false, refreshing: false } as Record<string, unknown>,
  namespaces: null as string[] | null,
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../strings', () => ({}))
vi.mock('../usePanelResult', () => ({ usePanelResult: () => state.read }))
vi.mock('../screenHooks', () => ({ useAfter: (on: boolean) => on, usePageVisible: () => true, useWidth: () => [{ current: null }, 800] }))
vi.mock('../PanelFrame', () => ({ default: () => null }))
vi.mock('./QueryBox', () => ({ default: () => null }))
vi.mock('../ChoicePicker', () => ({ default: () => null }))
vi.mock('./AddToDashboardDialog', () => ({ default: () => null }))
vi.mock('./useCompletionSource', () => ({ useCompletionSource: () => ({}) }))
vi.mock('../useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('../useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [] }) }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true, namespacesOn: () => state.namespaces }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  const everything = obsSourcesOf({
    cluster: 'kind-a', permissionsReady: true, can: () => true,
    features: { logSearch: { enabled: true, clusters: ['kind-a'], backend: 'loki' }, traceStore: { enabled: true, clusters: ['kind-a'], backend: 'tempo' } } as never,
    prometheus: { available: true } as never,
  })
  return { useObsSources: () => everything }
})

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

import { mount, type Mounted } from '../renderTest'
import ExplorePage from './ExplorePage'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  state.namespaces = null
})

const page = async () => {
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: ['/?store=prometheus&expr=up'] }, createElement(ExplorePage))))
  return mounted
}
const answer = (cost: Record<string, unknown>) => ({ loading: false, refreshing: false, result: { frames: [{ refId: 'A', name: 'a', labels: {}, times: [1], values: [1] }], moreSeries: 0, logs: [], logsTruncated: false, costs: [{ refId: 'A', ms: 5, points: 1, series: 1, ...cost }] } })

describe('alert rules using a metric, on a run on screen', () => {
  it('is offered to a grant of the whole cluster', async () => {
    state.read = answer({})
    const m = await page()
    expect(m.find('explore-ran')).not.toBeNull()
    expect(m.find('explore-used-alerts-ask')).not.toBeNull()
  })

  it('is not offered to a grant limited to namespaces', async () => {
    state.namespaces = ['team-a']
    state.read = answer({})
    const m = await page()
    expect(m.find('explore-ran')).not.toBeNull()
    expect(m.find('explore-used-alerts-ask')).toBeNull()
  })
})

describe('the size line under Run on a run on screen', () => {
  it('shows the samples the store said it read when the read asked for the whole range', async () => {
    state.read = answer({ samples: 90, askedPoints: 61, wholePoints: 61 })
    expect((await page()).find('explore-size')?.textContent).toContain('dashboards.edit.wb.costStore')
  })

  it('keeps the estimate when the read asked only for the tail of the range', async () => {
    state.read = answer({ samples: 5, askedPoints: 2, wholePoints: 61 })
    expect((await page()).find('explore-size')?.textContent).not.toContain('dashboards.edit.wb.costStore')
  })
})
