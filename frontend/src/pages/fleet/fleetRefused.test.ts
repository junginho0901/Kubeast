import { afterEach, describe, expect, it, vi } from 'vitest'

// A cluster that refused Kubeast's credentials is not "No answer" or "Unreachable" on Fleet: its row says refused.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'a', setCurrentCluster: () => {} }) }))
const chat = vi.hoisted(() => ({ layer: null as { summary: string; data?: Record<string, any> } | null }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: typeof chat.layer) => { chat.layer = input } }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: {}, isPlaceholderData: false }) }))

import { mount, type Mounted } from '@/testing/renderTest'
import { act, createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { api } from '@/services/api'
import Fleet from '../Fleet'
import { failureState } from './cells'

const refused = { response: { status: 502, data: { code: 'cluster_credentials_refused', detail: 'cluster b refused the credentials' } } }

let mounted: Mounted | null = null
afterEach(async () => { await mounted?.unmount(); mounted = null; vi.restoreAllMocks() })

describe('Fleet with a cluster that refused its credentials', () => {
  it('is a state of its own, apart from no answer', () => {
    expect(failureState(refused)).toBe('refused')
    expect(failureState({ response: { status: 502 } })).toBe('noAnswer')
  })

  it('says refused in the row, with the sentence the other screens show', async () => {
    vi.spyOn(api, 'getClusterCounts').mockRejectedValue(refused)
    vi.spyOn(api, 'prometheusQuery').mockRejectedValue(refused)
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    queries.setQueryData(['clusters-accessible'], [{ id: 'b', display_name: 'b', health_status: 'unreachable' }])
    mounted = await mount(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: queries }, createElement(Fleet))))
    await act(async () => { await vi.waitFor(() => expect(chat.layer?.data?.clusters?.[0]?.nodes).toBe('fleet.refused'), { timeout: 20_000, interval: 100 }) })
    expect(chat.layer?.data?.clusters[0].refused).toBe('cluster b refused the credentials')
    expect(mounted.find('fleet-nodes')?.textContent).toBe('fleet.refused')
    expect(mounted.find('fleet-row-b')?.textContent).not.toContain('healthValue')
  })
})
