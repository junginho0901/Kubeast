import { afterEach, describe, expect, it, vi } from 'vitest'

// The Fleet table with many clusters: it has the list footer, a page holds its share of the clusters in the list's order,
// the footer counts all of them, and turning a page reads nothing more.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, o?: Record<string, unknown>) => (key === 'common.paginationRange' ? `range ${o?.start}-${o?.end}/${o?.total}` : key) }),
}))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'c000', setCurrentCluster: () => {} }) }))
const chat = vi.hoisted(() => ({ layer: null as { summary: string; data?: { clusters?: unknown[] } } | null }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: typeof chat.layer) => { chat.layer = input } }))
// 25 rows a page, the footer's choice (the test's DOM measures no heights)
vi.mock('@/utils/pageSize', async (real) => ({ ...(await real<typeof import('@/utils/pageSize')>()), usePageSize: () => 25 }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: { ai: { enabled: true }, alertInvestigation: { enabled: true } }, isPlaceholderData: false }) }))

import { mount, type Mounted } from '@/testing/renderTest'
import { act, createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { client } from '@/services/api/client'
import Fleet from '../Fleet'

const ids = Array.from({ length: 120 }, (_, i) => `c${String(i).padStart(3, '0')}`)
const sent: string[] = []
client.defaults.adapter = async (config) => {
  sent.push(String(config.url))
  const answer = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config })
  if (config.url === '/alerts/inbox') return answer({ items: [], total: 0, counts_by_cluster: Object.fromEntries(ids.map((id) => [id, 0])) })
  if (config.url === '/cluster/cluster-counts') return answer({ cluster_version: 'v1.34.2', node_count: Number(String(config.params.cluster).slice(1)), pod_count: 7 })
  return answer({ available: false, results: [] })
}

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

describe('Fleet with 120 clusters', () => {
  it('pages the table, counts them all and reads nothing on a page turn', async () => {
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    queries.setQueryData(['clusters-accessible'], ids.map((id) => ({ id })))
    mounted = await mount(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: queries }, createElement(Fleet))))
    await mounted.settle()
    const shown = () => mounted!.findAll((n) => /^fleet-row-/.test(n.attributes?.['data-testid'] ?? '')).map((n) => n.attributes['data-testid'].slice('fleet-row-'.length))
    const pager = () => mounted!.find('fleet-pager')?.textContent ?? ''
    const turn = async (label: string) => {
      const button = mounted!.findAll((n) => n.attributes?.['aria-label'] === label)[0]
      await act(async () => { (mounted!.props(button).onClick as () => void)() })
      await mounted!.settle()
    }
    expect(shown()).toEqual(ids.slice(0, 25))
    expect(pager()).toContain('range 1-25/120')
    expect(pager()).toContain('1 / 5')
    const reads = sent.length
    for (let p = 1; p < 5; p++) await turn('common.next')
    expect(shown()).toEqual(ids.slice(100))
    expect(pager()).toContain('range 101-120/120')
    const last = mounted.find('fleet-row-c119')?.textContent ?? ''
    expect(last).toContain('119')
    expect(last).toContain('fleet.notRead')
    expect(sent).toHaveLength(reads)
    // the chat is told of every cluster, not of the page
    expect(chat.layer?.summary).toBe('fleet: 120 clusters')
    expect(chat.layer?.data?.clusters).toHaveLength(120)
    // a list that got shorter leaves no empty page
    await act(async () => { queries.setQueryData(['clusters-accessible'], ids.slice(0, 30).map((id) => ({ id }))) })
    await mounted.settle()
    expect(shown()).toEqual(ids.slice(25, 30))
    expect(pager()).toContain('2 / 2')
  })
})
