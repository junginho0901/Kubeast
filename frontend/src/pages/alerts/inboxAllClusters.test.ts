import { afterEach, describe, expect, it, vi } from 'vitest'

// "All clusters" reads the inbox of every cluster the person has in one request; a row of another cluster than the
// selected one shows no live state and links no object, both being asked of the selected cluster.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'a', setCurrentCluster: () => {} }) }))
const told: Array<{ data: Record<string, unknown> }> = []
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (c: { data: Record<string, unknown> } | null) => { if (c) told.push(c) } }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({
  useClusterFeatures: () => ({ data: { ai: { enabled: true }, alertInvestigation: { enabled: true }, alertStore: { enabled: true, clusters: ['a', 'b'] } }, isPlaceholderData: false }),
}))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: [] }) }))
vi.mock('@/hooks/useDashboardLink', () => ({ useDashboardLink: () => true }))
vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10 }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => false }))

import { mount, type Mounted } from '@/testing/renderTest'
import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { client } from '@/services/api/client'
import { setCurrentClusterRef } from '@/services/clusterRef'
import AlertInbox from './AlertInbox'
import { inboxClusterIds } from '@/utils/alertInbox'

const row = (id: string, cluster: string) => ({
  id, cluster, fingerprint: 'f', alertname: `Alert-${id}`, severity: 'critical', namespace: 'web', summary: '', status: 'firing',
  labels: { pod: `api-${id}`, namespace: 'web' }, starts_at: '2026-12-22T00:00:00Z', resolved_at: null, first_received_at: '2026-12-22T00:00:00Z',
  last_received_at: '2026-12-22T00:00:00Z', received_count: 1, acknowledged: false, assignee: '', done: false, investigation: null,
})

// what goes out, after the client has added what it adds
const sent: Array<Record<string, unknown>> = []
client.defaults.adapter = async (config) => {
  const answer = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config })
  if (config.url === '/alerts/inbox') {
    const params = { ...(config.params as Record<string, unknown>) }
    sent.push(params)
    const items = params.clusters ? [row('1', 'a'), row('2', 'b')] : [row('1', 'a')]
    return answer({ items, total: items.length, counts: { firing: items.length, stale: 0, resolved: 0 }, stale_hours: 8, severities: [], ...(params.clusters ? { counts_by_cluster: { a: 1, b: 1 } } : {}) })
  }
  if (config.url === '/alertstore/alerts') return answer({ alerts: [{ fingerprint: 'f', state: 'silenced', silencedBy: ['s'] }], total: 1, truncated: false })
  throw new Error(`not stood in for: ${config.url}`)
}

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  sent.length = 0
  told.length = 0
})

const open = async (clusters: Array<{ id: string; display_name: string }>) => {
  setCurrentClusterRef('a')
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  queries.setQueryData(['clusters-accessible'], clusters)
  mounted = await mount(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: queries }, createElement(AlertInbox))))
  await mounted.settle()
  return mounted
}

const TWO = [{ id: 'b', display_name: 'Beta' }, { id: 'a', display_name: 'Alpha' }]

describe('the Alerts inbox over all clusters', () => {
  it('starts on the selected cluster and offers the choice only with two clusters', async () => {
    const one = await open([TWO[1]])
    expect(one.find('alert-scope-all')).toBeNull()
    await one.unmount()
    sent.length = 0
    const m = await open(TWO)
    expect(m.find('alert-scope-all')).not.toBeNull()
    expect(sent[0].cluster).toBe('a')
    expect(sent[0].clusters).toBeUndefined()
    expect(m.find('alert-row-cluster')).toBeNull()
  })

  it('asks for every cluster at once, without the selected one, and names each row\'s', async () => {
    const m = await open(TWO)
    await m.click(m.find('alert-scope-all'))
    await m.settle()
    const last = sent[sent.length - 1]
    expect(last.clusters).toBe('a,b')
    // null is left out of the address
    expect(last.cluster).toBeNull()
    expect(m.find('alert-row-1')?.textContent).toContain('Alpha')
    expect(m.find('alert-row-2')?.textContent).toContain('Beta')
  })

  it('shows the live state and the object link for the selected cluster\'s rows only', async () => {
    const m = await open(TWO)
    await m.click(m.find('alert-scope-all'))
    await m.settle()
    expect(m.find('alert-row-1')?.textContent).toContain('alertInbox.live.silenced')
    expect(m.find('alert-row-2')?.textContent).not.toContain('alertInbox.live.silenced')
    expect(m.find('alert-row-2')?.textContent).toContain('Pod/api-2')
    expect(client.getUri({ url: '/alerts/inbox', params: { cluster: null, clusters: 'a,b' } })).not.toContain('cluster=')
  })

  it('names the clusters it was not let read, on the screen and to the AI', async () => {
    const m = await open([...TWO, { id: 'c', display_name: 'Gamma' }])
    await m.click(m.find('alert-scope-all'))
    await m.settle()
    expect(m.find('alert-scope-not-read')).not.toBeNull()
    const data = told[told.length - 1].data
    expect(data.clusters).toEqual(['a', 'b'])
    expect(data.clusters_not_read).toEqual(['Gamma'])
  })

  it('keeps the selected cluster among those asked when there are too many', () => {
    const ids = Array.from({ length: 60 }, (_, i) => `c${String(i).padStart(2, '0')}`)
    const asked = inboxClusterIds(ids, 'c59')
    expect(asked).toHaveLength(50)
    expect(asked).toContain('c59')
  })
})
