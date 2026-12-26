import { afterEach, describe, expect, it, vi } from 'vitest'

// An investigation shown on an alert that fired again may be of an earlier firing, and an incident's may be older than some of
// its alerts: what the list, the window and the floating chat say of it.

const state = vi.hoisted(() => ({ layers: {} as Record<string, Record<string, unknown>> }))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'a', setCurrentCluster: () => {} }) }))
vi.mock('@/hooks/useAIContext', () => ({
  useAIContext: (layer: { source?: string; data?: Record<string, unknown> } | null) => { if (layer) state.layers[layer.source ?? 'base'] = layer.data ?? {} },
}))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: () => true }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: { ai: { enabled: true }, alertInvestigation: { enabled: true } }, isPlaceholderData: false }) }))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: [] }) }))
vi.mock('@/hooks/useDashboardLink', () => ({ useDashboardLink: () => false }))
vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10 }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => false }))

import { mount, type Mounted } from '@/testing/renderTest'
import { createElement, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { client } from '@/services/api/client'
import { setCurrentClusterRef } from '@/services/clusterRef'
import AlertInbox from './AlertInbox'
import IncidentList from './IncidentList'

Object.assign(Object.getPrototypeOf(document.createElement('div')), { querySelectorAll: () => [], focus: () => {} })

const now = { permission: 'resource.alert.investigate', allowed: true, reason: '', until: null, automatic: true, budget: 0, used: 0 }
const alertWith = (earlier: boolean) => ({
  id: 'x1', cluster: 'a', fingerprint: 'f', alertname: 'PodCrashLooping', severity: 'critical', namespace: 'web', summary: '', status: 'firing',
  labels: { alertname: 'PodCrashLooping', namespace: 'web' }, annotations: {}, generator_url: '', alertmanager_url: '', receiver: '',
  note: '', note_by: '', note_at: null, starts_at: '2026-12-22T00:00:00Z', resolved_at: null, first_received_at: '2026-12-22T00:00:00Z',
  last_received_at: '2026-12-22T00:00:00Z', received_count: 1,
  acknowledged: false, acked_by: '', acked_at: null, assignee: '', done: false, done_by: '', done_at: null,
  investigation: {
    id: 'inv-1', status: 'done', skip_reason: '', requested_by: '', received_at: '2026-12-21T00:01:00Z', starts_at: earlier ? '2026-12-21T00:00:00Z' : '2026-12-22T00:00:00Z',
    earlier_firing: earlier,
  },
  investigate_now: earlier ? now : { ...now, allowed: false, reason: 'investigated' },
})
const incident = {
  id: 'i1', cluster: 'a', title: 'web is down', state: 'open', created_at: '2026-12-21T00:00:00Z', updated_at: '2026-12-22T00:00:00Z', resolved_at: null,
  alert_count: 3, suggested_count: 0, top_severity: 'critical', first_at: '2026-12-21T00:00:00Z', last_at: '2026-12-22T00:00:00Z',
}

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  state.layers = {}
})

const draw = async (screen: ReactElement, answers: Record<string, unknown>, path = '/alerts') => {
  setCurrentClusterRef('a')
  client.defaults.adapter = async (config) => {
    if (!(config.url! in answers)) throw new Error(`not stood in for: ${config.url}`)
    return { data: answers[config.url!], status: 200, statusText: 'OK', headers: {}, config }
  }
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  mounted = await mount(createElement(MemoryRouter, { initialEntries: [path] }, createElement(QueryClientProvider, { client: queries }, screen)))
  await mounted.settle()
  await mounted.settle()
  return mounted
}

describe('an investigation of an earlier firing', () => {
  const inbox = (earlier: boolean) => {
    const alert = alertWith(earlier)
    return draw(createElement(AlertInbox), { '/alerts/inbox': { items: [alert], total: 1, counts: { firing: 1, stale: 0, resolved: 0 }, severities: [], stale_hours: 8 }, '/alerts/inbox/x1': alert }, '/alerts?alert=x1')
  }

  it('is named as such in the list, the window and the chat, and this firing may be investigated', async () => {
    const m = await inbox(true)
    expect(m.find('alert-investigation-earlier')).not.toBeNull()
    expect(m.find('alert-investigation-earlier-firing')?.textContent).toBe('alertInbox.earlierFiring.since')
    expect(m.find('alert-investigate-now')).not.toBeNull()
    expect(state.layers.AlertDetailModal.investigation_of_earlier_firing).toBe('alertInbox.earlierFiring.since')
    expect((state.layers.base.items as Array<Record<string, unknown>>)[0].investigation_of_earlier_firing).toBe(true)
  })

  it('is not said of this firing\'s', async () => {
    const m = await inbox(false)
    expect(m.find('alert-investigation-status')).not.toBeNull()
    expect(m.find('alert-investigation-earlier')).toBeNull()
    expect(m.find('alert-investigation-earlier-firing')).toBeNull()
    expect(m.find('alert-investigate-now')).toBeNull()
    expect(state.layers.AlertDetailModal.investigation_of_earlier_firing).toBeUndefined()
  })
})

describe('the investigation of an incident', () => {
  it('says how many of its alerts came after it', async () => {
    const m = await draw(createElement(IncidentList, { cluster: 'a', onOpenAlert: () => {} }), {
      '/alerts/incidents': { items: [incident], total: 1 },
      '/alerts/incidents/i1': {
        ...incident, alerts: [], suggested: [], investigate_now: { ...now, allowed: false, reason: 'investigated' },
        investigation: { ...alertWith(false).investigation, started_at: '2026-12-21T00:02:00Z', alerts_since: 1 },
      },
    })
    await m.click(m.find('incident-row-i1'))
    await m.settle()
    await m.settle()
    expect(m.find('incident-investigation-status')).not.toBeNull()
    expect(m.find('incident-investigation-since')?.textContent).toBe('alertIncidents.alertsSince')
    expect(m.find('incident-investigate-again')).not.toBeNull()
  })
})
