import { afterEach, describe, expect, it, vi } from 'vitest'

// A scrape without honorLabels keeps the collector's `namespace`, which the server stores as the alert's: the screen
// names the object's.

const state = vi.hoisted(() => ({
  told: [] as Array<{ source?: string; data?: Record<string, unknown> } | null>,
  selected: 'b',
  draw: null as (() => void) | null,
  silences: [] as Array<string | undefined>,
  opened: [] as string[],
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/contexts/ClusterContext', async () => {
  const { useEffect, useState } = await import('react')
  const { setCurrentClusterRef } = await import('@/services/clusterRef')
  return {
    useCluster: () => {
      const [, redraw] = useState(0)
      useEffect(() => { state.draw = () => redraw((n) => n + 1) })
      return { currentCluster: state.selected, setCurrentCluster: (id: string) => { state.selected = id; setCurrentClusterRef(id); state.draw?.() } }
    },
  }
})
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (s: (typeof state.told)[number]) => { state.told.push(s) } }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({
  useClusterFeatures: () => ({ data: { ai: { enabled: true }, alertInvestigation: { enabled: true }, alertStore: { enabled: true, clusters: ['a', 'b'], silences: true } }, isPlaceholderData: false }),
}))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: [] }) }))
vi.mock('@/hooks/useDashboardLink', () => ({ useDashboardLink: () => true }))
vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10 }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: (t: { name: string }) => { state.opened.push(t.name) } }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => false }))

import { mount, type Mounted } from '@/testing/renderTest'
import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { client } from '@/services/api/client'
import { setCurrentClusterRef } from '@/services/clusterRef'
import AlertInbox from './AlertInbox'

// the window's focus trap asks for its controls, which the few DOM parts of renderTest do not have
Object.assign(Object.getPrototypeOf(document.createElement('div')), { querySelectorAll: () => [], focus: () => {} })

// the console's own client, up to the wire: what the cluster of a silence that goes out is
client.defaults.adapter = async (config) => {
  const answer = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config })
  if (config.method === 'post' && config.url === '/alertstore/silences') {
    state.silences.push((config.params as { cluster?: string } | undefined)?.cluster)
    return answer({ silenceID: 's1' })
  }
  if (config.url === '/alerts/inbox/x1') return answer(alert)
  if (config.url === '/alerts/inbox') return answer({ items: [alert], total: 1 })
  throw new Error(`not stood in for: ${config.url}`)
}

const alert = {
  id: 'x1', cluster: 'a', fingerprint: 'f', alertname: 'KubePodCrashLooping', severity: 'critical', namespace: 'monitoring', summary: '', status: 'firing',
  labels: { alertname: 'KubePodCrashLooping', job: 'kube-state-metrics', namespace: 'monitoring', exported_namespace: 'shop', exported_pod: 'cart-1', pod: 'ksm-0' },
  annotations: {}, generator_url: '', alertmanager_url: '', receiver: '',
  note: '', note_by: '', note_at: null, starts_at: '2026-12-22T00:00:00Z', resolved_at: null, last_received_at: '2026-12-22T00:00:00Z', received_count: 1,
  acknowledged: false, acked_by: '', acked_at: null, assignee: '', done: false, done_by: '', done_at: null, investigation: null,
}

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
})

describe('an alert whose namespace label the scrape moved', () => {
  it('names the object\'s namespace in the table, the window and its dashboards link', async () => {
    setCurrentClusterRef('a')
    state.selected = 'a'
    const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false } } })
    queries.setQueryData(['alert-inbox', 'one', 'x1'], alert)
    mounted = await mount(createElement(MemoryRouter, { initialEntries: ['/alerts?alert=x1'] },
      createElement(QueryClientProvider, { client: queries }, createElement(AlertInbox))))
    await mounted.settle()
    expect(String(mounted.props(mounted.find('alert-open-in-dashboards')).href)).toContain('namespace=shop')
    const row = mounted.find('alert-row-x1')
    expect(row).not.toBeNull()
    expect(row?.textContent).toContain('shop')
    expect(row?.textContent).not.toContain('monitoring')
  })
})

// the window's layer for the chat, as last told
const open = async (labels: Record<string, string>, on = 'a') => {
  setCurrentClusterRef(on)
  state.selected = on
  state.told = []
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false } } })
  queries.setQueryData(['alert-inbox', 'one', 'x1'], { ...alert, labels })
  mounted = await mount(createElement(MemoryRouter, { initialEntries: ['/alerts?alert=x1'] },
    createElement(QueryClientProvider, { client: queries }, createElement(AlertInbox))))
  await mounted.settle()
  return { m: mounted, data: state.told.filter((l) => l?.source === 'AlertDetailModal').at(-1)!.data! }
}

describe('what the chat is told of the object an alert window offers', () => {
  it('is the object the window opens', async () => {
    const { m, data } = await open(alert.labels)
    const object = data.object as { kind: string; namespace: string; name: string }
    expect(object).toEqual({ kind: 'Pod', namespace: 'shop', name: 'cart-1' })
    expect(m.find('alert-detail-object')?.textContent).toContain(`${object.kind}/${object.name}`)
    expect(data.object_unknown).toBeUndefined()
  })

  it('says it is of another cluster than the console reads', async () => {
    const { m, data } = await open(alert.labels, 'b')
    expect(m.find('alert-detail-object')).toBeNull()
    expect(data.cluster).toBe('a')
    expect(data.other_cluster).toBe('this alert is of cluster a and the console is on b: reads go to b')
  })

  it('says nothing of another cluster on its own', async () => {
    const { data } = await open(alert.labels)
    expect(data.cluster).toBe('a')
    expect(data.other_cluster).toBeUndefined()
  })

  it('is why the window offers none', async () => {
    const { m, data } = await open({ alertname: 'A', job: 'node-exporter', instance: '10.0.0.7:9100', namespace: 'monitoring', pod: 'kps-prometheus-node-exporter-x7k2p' })
    expect(data.object).toBeUndefined()
    expect(m.find('alert-detail-object')).toBeNull()
    expect(data.object_unknown).toEqual(expect.stringContaining('No object is offered'))
    // the test's `t` gives the key back: the window draws the reason of this key
    expect(m.find('alert-detail-no-object')?.textContent).toBe('alertInbox.noObject')
  })
})
