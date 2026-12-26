import { afterEach, describe, expect, it, vi } from 'vitest'

// A scrape without honorLabels keeps the collector's `namespace`, which the server stores as the alert's: the screen
// names the object's.

const state = vi.hoisted(() => ({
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
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => {} }))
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
import { act, createElement } from 'react'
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
