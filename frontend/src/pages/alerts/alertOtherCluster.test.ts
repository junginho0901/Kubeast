import { afterEach, describe, expect, it, vi } from 'vitest'

// An alert's window opens by ?alert= on whatever cluster the console is on. A silence and the alert's object are asked of
// the selected cluster, so for an alert of another one the window offers neither until that cluster is selected.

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
  throw new Error(`not stood in for: ${config.url}`)
}

const alert = {
  id: 'x1', cluster: 'a', fingerprint: 'f', alertname: 'PodCrashLooping', severity: 'critical', namespace: 'web', summary: '', status: 'firing',
  labels: { alertname: 'PodCrashLooping', namespace: 'web', pod: 'api-0', cluster: 'a' }, annotations: {}, generator_url: '', alertmanager_url: '', receiver: '',
  note: '', note_by: '', note_at: null, starts_at: '2026-12-22T00:00:00Z', resolved_at: null, last_received_at: '2026-12-22T00:00:00Z', received_count: 1,
  acknowledged: false, acked_by: '', acked_at: null, assignee: '', done: false, done_by: '', done_at: null, investigation: null,
}

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  state.draw = null
  state.silences = []
  state.opened = []
})

const open = async (selected: string) => {
  state.selected = selected
  setCurrentClusterRef(selected)
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false } } })
  queries.setQueryData(['alert-inbox', 'one', 'x1'], alert)
  mounted = await mount(createElement(MemoryRouter, { initialEntries: ['/alerts?alert=x1'] },
    createElement(QueryClientProvider, { client: queries }, createElement(AlertInbox))))
  await mounted.settle()
  return mounted
}

// Silence, a reason, make it: as far as the window lets the person go
const silence = async (m: Mounted) => {
  if (!m.find('alert-silence')) return
  await m.click(m.find('alert-silence'))
  await m.change(m.find('silence-comment'), 'noisy')
  await m.click(m.find('silence-create'))
  await m.settle()
}

describe('the window of an alert of another cluster', () => {
  it('sends no silence to the selected cluster, and offers neither Silence nor the object', async () => {
    const m = await open('b')
    await silence(m)
    expect(state.silences).toEqual([])
    expect(m.find('alert-silence')).toBeNull()
    expect(m.find('alert-detail-object')).toBeNull()
    expect(m.find('alert-other-cluster')).not.toBeNull()
    expect(String(m.props(m.find('alert-open-in-dashboards')).href)).toContain('cluster=a')
  })

  it('silences on the alert\'s cluster after the switch it offers', async () => {
    const m = await open('b')
    await m.click(m.find('alert-switch-cluster'))
    await m.settle()
    await silence(m)
    expect(state.silences).toEqual(['a'])
    await m.click(m.find('alert-detail-object'))
    expect(state.opened).toEqual(['api-0'])
  })

  it('is as before on the alert\'s own cluster', async () => {
    const m = await open('a')
    expect(m.find('alert-other-cluster')).toBeNull()
    await silence(m)
    expect(state.silences).toEqual(['a'])
  })
})
