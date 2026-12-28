import { afterEach, describe, expect, it, vi } from 'vitest'

// The Fleet screen reads each cluster on its own: a cluster that does not answer or a cell the person may not read says
// so and is never 0, the other lines are drawn meanwhile, and nothing is read on a timer.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
const chosen: string[] = []
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'a', setCurrentCluster: (id: string) => chosen.push(id) }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: { ai: { enabled: true }, alertInvestigation: { enabled: true } }, isPlaceholderData: false }) }))

import { mount, type Mounted } from '@/testing/renderTest'
import { createElement } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { client } from '@/services/api/client'
import { setCurrentClusterRef } from '@/services/clusterRef'
import Fleet from '../Fleet'

import { failureState } from './cells'

const sent: Array<{ url: string; params: Record<string, unknown> }> = []
const refused = (status: number) => Object.assign(new Error(String(status)), { response: { status, data: {} } })
client.defaults.adapter = async (config) => {
  const params = { ...(config.params as Record<string, unknown>) }
  sent.push({ url: String(config.url), params })
  const answer = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config })
  if (config.url === '/alerts/inbox') return answer({ items: [], total: 0, counts_by_cluster: { a: 0, b: 3114 } })
  // c never answers
  if (params.cluster === 'c') return new Promise(() => {})
  if (config.url === '/cluster/cluster-counts') {
    if (params.cluster === 'b') throw refused(503)
    return answer({ cluster_version: 'v1.34.2', node_count: null, pod_count: 1042, refused: ['nodes'], estimated: ['pods'], partial: ['pods'] })
  }
  if (config.url === '/cluster/prometheus/query') {
    if (params.cluster === 'b') throw refused(403)
    return answer({ available: true, results: [{ metric: {}, value: 12.34 }] })
  }
  throw new Error(`not stood in for: ${config.url}`)
}

let at = ''
function Where() {
  const { pathname, search } = useLocation()
  at = pathname + search
  return null
}

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  sent.length = 0
})

describe('a failed cell read', () => {
  const of404 = (detail: string) => failureState({ response: { status: 404, data: { detail } } })
  it('is not drawn as an empty cell when the cluster is gone', () => {
    expect(of404('cluster not found')).toBe('failed')
    expect(of404('no Prometheus')).toBe('none')
  })
})

describe('Fleet', () => {
  it('reads each cluster by name and says what it could not read', async () => {
    setCurrentClusterRef('a')
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    queries.setQueryData(['clusters-accessible'], [{ id: 'a', display_name: 'Alpha', health_status: 'healthy' }, { id: 'b', display_name: 'Beta' }, { id: 'c', display_name: 'Gamma' }])
    mounted = await mount(createElement(MemoryRouter, { initialEntries: ['/fleet'] }, createElement(QueryClientProvider, { client: queries }, createElement(Fleet)), createElement(Where)))
    await mounted.settle()
    const row = (id: string) => mounted!.find(`fleet-row-${id}`)?.textContent ?? ''
    expect(row('a')).toContain('fleet.forbidden')
    expect(row('a')).toContain('≥≈1,042')
    expect(row('b')).toContain('3,114')
    expect(row('a')).toContain('12.3%')
    expect(row('b')).toContain('fleet.unreachable')
    expect(row('b')).toContain('fleet.forbidden')
    expect(row('b')).not.toContain('0')
    expect(row('c')).toContain('fleet.loading')
    // nothing more is asked of a cluster whose counts are still out
    expect(sent.filter((s) => s.params.cluster === 'c')).toHaveLength(1)
    const titles = (id: string) => mounted!.findAll((n) => n.attributes?.['data-testid'] === `fleet-row-${id}`)
      .flatMap((r) => r.childNodes.filter((c) => c.attributes['data-testid'] === 'fleet-alerts'))
      .map((c) => c.childNodes[0].attributes.title)
    expect(titles('b')).toEqual(['fleet.alertsLast'])
    expect(titles('a')).toEqual([undefined])
    expect(mounted.findAll((n) => n.attributes?.title === 'fleet.col.alertsNote')).toHaveLength(1)
    expect(sent.filter((s) => s.url === '/alerts/inbox').map((s) => s.params)).toEqual([{ clusters: 'a,b,c', limit: '1', cluster: null }])
    expect(sent.filter((s) => s.url === '/cluster/cluster-counts').map((s) => s.params.cluster).sort()).toEqual(['a', 'b', 'c'])
    expect(sent).toHaveLength(8)

    // each name leads to its cluster, a line that could not be read included
    const links = mounted.findAll((n) => n.attributes?.['data-testid'] === 'fleet-cluster')
    expect(links.map((n) => n.attributes.href)).toEqual(['/?cluster=a', '/?cluster=b', '/?cluster=c'])
    const press = async (keys: Record<string, unknown>) => {
      const onClick = mounted!.props(links[1]).onClick as (e: unknown) => void
      await act(async () => { onClick({ button: 0, defaultPrevented: false, preventDefault() {}, ...keys }) })
    }
    // a new tab: this one keeps its cluster and its screen
    await press({ metaKey: true })
    expect(chosen).toEqual([])
    expect(at).toBe('/fleet')
    await press({})
    expect(chosen).toEqual(['b'])
    expect(at).toBe('/?cluster=b')
  })
})
