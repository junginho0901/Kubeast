import { afterEach, describe, expect, it, vi } from 'vitest'

// An alert of Kubeast's own engine in the inbox: Alertmanager holds it only when a contact point handed it over, so it
// is never said to be missing there, and Silence makes the engine's silence.

const state = vi.hoisted(() => ({
  mode: 'c' as string | undefined,
  inbox: true,
  storeOn: true,
  modules: [] as string[],
  held: [] as Array<Record<string, unknown>>,
  cut: false,
  handsOver: false, stale: false, failing: 0, statusFails: false,
  alert: {} as Record<string, unknown>,
  posts: [] as Array<{ url?: string; body: Record<string, unknown> }>,
  denied: [] as string[], gets: [] as string[],
  layers: [] as Array<{ source?: string; data?: Record<string, any> }>,
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => {} }, // the dashboards module's pages load the real i18n
}))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'a', setCurrentCluster: () => {} }) }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: (input: { source?: string } | null) => { if (input) state.layers.push(input) } }))
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ has: (key: string) => !state.denied.includes(key) }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({
  useClusterFeatures: () => ({ data: { ai: { enabled: true }, alertInvestigation: { enabled: state.inbox }, alertStore: { enabled: state.storeOn, clusters: ['a'], silences: true }, alerting: state.mode ? { mode: state.mode } : undefined }, isPlaceholderData: false }),
}))
vi.mock('@/modules/useModulesOn', () => ({ useModulesOn: () => ({ names: state.modules }) }))
vi.mock('@/hooks/useDashboardLink', () => ({ useDashboardLink: () => false }))
vi.mock('@/hooks/useAdaptiveTable', () => ({ useAdaptiveTable: () => ({ containerRef: { current: null }, bodyRef: { current: null }, theadRef: { current: null }, firstRowRef: { current: null }, rowsPerPage: 10 }) }))
vi.mock('@/components/ResourceDetailContext', () => ({ useResourceDetail: () => ({ open: () => {} }) }))
vi.mock('@/services/confirm', () => ({ useConfirm: () => async () => false }))
vi.mock('./engine/EngineTab', async () => {
  const { createElement } = await import('react')
  return { default: ({ tab }: { tab: string }) => createElement('div', { 'data-testid': `engine-panel-${tab}` }) }
})
vi.mock('./ReceiversTab', async () => {
  const { createElement } = await import('react')
  return { default: () => createElement('div', { 'data-testid': 'receivers-panel' }) }
})
// The module's own page is loaded lazily and reads its stores: stood in for, so that what it needs does not decide this test.
vi.mock('@/modules/dashboards/alerts/rules/AlertRulesTab', async () => {
  const { createElement } = await import('react')
  return { default: () => createElement('div', { 'data-testid': 'module-panel-rules' }) }
})

import { mount, type Mounted } from '@/testing/renderTest'
import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { client } from '@/services/api/client'
import { setCurrentClusterRef } from '@/services/clusterRef'
import { announceCreated, createdNoticeNow } from '@/services/createdNoticeStore'
import AlertInbox from './AlertInbox'

Object.assign(Object.getPrototypeOf(document.createElement('div')), { querySelectorAll: () => [], focus: () => {} })

const ALERT = {
  id: 'x1', cluster: 'a', fingerprint: 'f', alertname: 'PodCrashLooping', severity: 'critical', namespace: 'web', summary: '', status: 'firing',
  labels: { alertname: 'PodCrashLooping', namespace: 'web', pod: 'api-0' }, annotations: {}, generator_url: '', alertmanager_url: '', receiver: '',
  note: '', note_by: '', note_at: null, starts_at: '2026-12-22T00:00:00Z', resolved_at: null, last_received_at: '2026-12-22T00:00:00Z', received_count: 1,
  acknowledged: false, acked_by: '', acked_at: null, assignee: '', done: false, done_by: '', done_at: null, investigation: null,
}
const ENGINE = { ...ALERT, source: 'engine' }

client.defaults.adapter = async (config) => {
  const answer = (data: unknown) => ({ data, status: 200, statusText: 'OK', headers: {}, config })
  if (config.method === 'post') {
    state.posts.push({ url: config.url, body: JSON.parse(String(config.data)) })
    return answer({ id: 'es1' })
  }
  state.gets.push(String(config.url))
  if (config.url === '/alerts/inbox/x1') return answer(state.alert)
  if (config.url === '/alerts/inbox') return answer({ items: [state.alert], total: 1, counts: { firing: 1, stale: 0, resolved: 0 }, severities: [] })
  if (config.url === '/alertstore/alerts') return answer({ alerts: state.held, total: state.held.length + (state.cut ? 1 : 0), truncated: state.cut })
  if (config.url === '/alertengine/status') {
    if (state.statusFails) throw new Error('down')
    return answer({ alertmanager_contact: state.handsOver, stale: state.stale, failing_contacts: state.failing, last_pass_at: null })
  }
  throw new Error(`not stood in for: ${config.url}`)
}

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  announceCreated('', [])
  Object.assign(state, { mode: 'c', inbox: true, storeOn: true, modules: [], held: [], cut: false, handsOver: false, posts: [], layers: [], denied: [], gets: [], stale: false, failing: 0, statusFails: false })
})

const open = async (alert: Record<string, unknown>, path = '/alerts?alert=x1') => {
  state.alert = alert
  setCurrentClusterRef('a')
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  mounted = await mount(createElement(MemoryRouter, { initialEntries: [path] },
    createElement(QueryClientProvider, { client: queries }, createElement(AlertInbox))))
  await mounted.settle()
  await mounted.settle()
  return mounted
}

const meta = (m: Mounted) => m.find('alert-detail-meta')?.textContent ?? ''
const told = () => state.layers.filter((l) => l.source === 'AlertDetailModal').at(-1)?.data

describe('the window of an engine alert', () => {
  it('says nothing of Alertmanager when the store does not hold it, and silences it in the engine', async () => {
    const m = await open(ENGINE)
    expect(meta(m)).not.toContain('alertInbox.liveLabel')
    expect(told()).toMatchObject({ source: 'engine' })
    expect(told()?.live).toBeUndefined()
    expect(told()?.live_unknown).toBeUndefined()
    expect(m.find('alert-silence')).toBeNull()
    await m.click(m.find('alert-engine-silence'))
    expect(m.props(m.find('engine-silence-conditions')).value).toBe('alertname=PodCrashLooping\nnamespace=web\npod=api-0')
    await m.change(m.find('engine-silence-comment'), 'noisy')
    await m.click(m.find('engine-silence-save'))
    await m.settle()
    expect(state.posts.map((p) => p.url)).toEqual([expect.stringContaining('alertengine')])
    expect(state.posts[0].body.cluster_id).toBe('a')
    expect(createdNoticeNow()?.objects).toEqual([{ kind: 'Silence', name: 'es1' }])
  })

  it('shows what Alertmanager says of one handed to it, and offers a silence there too', async () => {
    state.held = [{ fingerprint: 'other', state: 'silenced', engineAlert: 'a/f' }]
    const m = await open(ENGINE)
    expect(meta(m)).toContain('alertInbox.live.silenced')
    expect(m.find('alert-silence')?.textContent).toContain('alertEngine.silences.inAlertmanager')
    expect(m.find('alert-engine-silence')).not.toBeNull()
  })

  it('says an Alertmanager contact point still gets the alerts, when there is one', async () => {
    state.handsOver = true
    const m = await open(ENGINE)
    await m.click(m.find('alert-engine-silence'))
    await m.settle()
    expect(m.find('engine-silence-alertmanager')?.textContent).toBe('alertEngine.silences.alertmanagerStill')
  })

  it('says nothing of one when there is none', async () => {
    const m = await open(ENGINE)
    await m.click(m.find('alert-engine-silence'))
    await m.settle()
    expect(m.find('engine-silence-alertmanager')).toBeNull()
  })

  it('offers no engine silence with the engine off', async () => {
    state.mode = undefined
    const m = await open(ENGINE)
    expect(m.find('alert-engine-silence')).toBeNull()
  })

  it('leaves an alert Alertmanager sent as it was', async () => {
    const m = await open(ALERT)
    expect(meta(m)).toContain('alertInbox.live.absent')
    expect(m.find('alert-silence')?.textContent).toContain('alertInbox.action.silence')
    expect(m.find('alert-engine-silence')).toBeNull()
  })
})

describe('the list of the inbox', () => {
  const rowsTold = () => state.layers.at(-1)?.data?.items

  it('marks no engine alert as missing from Alertmanager', async () => {
    const m = await open(ENGINE, '/alerts')
    expect(m.find('alert-row-x1')).not.toBeNull()
    expect(m.find('alert-live')).toBeNull()
    expect(rowsTold()).toEqual([expect.objectContaining({ source: 'engine' })])
    expect(rowsTold()[0].live).toBeUndefined()
  })

  it('calls no engine alert unknown when the store\'s list was cut', async () => {
    state.cut = true
    const m = await open(ENGINE, '/alerts')
    expect(m.find('alert-live-unknown')).toBeNull()
  })

  it('says on a row that it is Alertmanager\'s state that is unknown', async () => {
    state.cut = true
    const m = await open(ALERT, '/alerts')
    expect(m.find('alert-live-unknown')?.textContent).toBe('alertInbox.liveInAlertmanager')
  })

  it('names Alertmanager on what it silences of an engine alert', async () => {
    state.held = [{ fingerprint: 'other', state: 'silenced', engineAlert: 'a/f' }]
    const m = await open(ENGINE, '/alerts')
    expect(m.find('alert-live')?.textContent).toBe('alertInbox.liveInAlertmanager')
  })

  it('still marks one Alertmanager sent', async () => {
    const m = await open(ALERT, '/alerts')
    expect(m.find('alert-live')?.textContent).toContain('alertInbox.live.absent')
  })
})

describe('the engine on the first screen', () => {
  it('says that it has not judged any rule for a while', async () => {
    state.stale = true
    expect((await open(ALERT, '/alerts')).find('engine-stale')).not.toBeNull()
  })

  it('asks again on Refresh: a screen left open says that the engine stopped since', async () => {
    const m = await open(ALERT, '/alerts')
    state.stale = true
    await m.click(m.findAll((n) => n.nodeName === 'BUTTON' && n.textContent.includes('alertInbox.refresh'))[0])
    await m.settle()
    expect(m.find('engine-stale')).not.toBeNull()
  })

  it('says that its status could not be read, which is not that it runs', async () => {
    state.statusFails = true
    expect((await open(ALERT, '/alerts')).find('engine-status-failed')).not.toBeNull()
  })

  it('says nothing while it runs, and asks nothing without the engine', async () => {
    const m = await open(ALERT, '/alerts')
    expect(m.find('engine-stale')).toBeNull()
    expect(m.find('engine-status')).toBeNull()
  })
})

describe('messages that are not going out', () => {
  it('are said on the first screen', async () => {
    state.failing = 2
    expect((await open(ALERT, '/alerts')).find('engine-sends-failing')).not.toBeNull()
  })
})

describe('the Rules tab of a module beside the engine\'s', () => {
  it('is drawn alone, with no inbox and no alert store', async () => {
    Object.assign(state, { inbox: false, storeOn: false, modules: ['dashboards'] })
    const m = await open(ALERT, '/alerts')
    expect(m.find('engine-panel-rules')).not.toBeNull()
    await m.click(m.find('alert-tab-rules'))
    await vi.waitFor(async () => {
      await m.settle()
      expect(m.find('module-panel-rules')).not.toBeNull()
    }, 5000)
    expect(m.find('engine-panel-rules')).toBeNull()
  })
})

describe('a person who has another tab but neither the inbox nor the store', () => {
  const opened = async (over: Partial<typeof state>) => {
    Object.assign(state, { storeOn: false, ...over })
    const m = await open(ALERT, '/alerts')
    const { act } = await import('react')
    await act(async () => { await vi.dynamicImportSettled() })
    await m.settle()
    return m
  }
  const panels = ['receivers-panel', 'module-panel-rules', 'engine-panel-rules', 'engine-panel-contacts']
  const drawn = (m: Mounted) => panels.filter((id) => m.find(id))

  it.each([
    ['engine contact points with admin.alerting.manage alone', { denied: ['resource.pod.read'] }, 'engine-panel-contacts'],
    ['the module\'s Rules with the inbox off', { mode: undefined, inbox: false, modules: ['dashboards'] }, 'module-panel-rules'],
    ['the module\'s Rules without pod read', { mode: undefined, denied: ['resource.pod.read'], modules: ['dashboards'] }, 'module-panel-rules'],
    ['Receivers & routes in mode b', { mode: 'b', inbox: false, modules: ['dashboards'] }, 'receivers-panel'],
  ])('opens on %s, with no refusal and no read of the inbox', async (_, over, panel) => {
    const m = await opened(over)
    expect(drawn(m)).toEqual([panel])
    expect(m.find('alert-inbox-forbidden')).toBeNull()
    expect(m.find('alert-tab-firing')).toBeNull()
    expect(state.gets.filter((u) => u.startsWith('/alerts/inbox') || u === '/alertstore/alerts')).toEqual([])
  })

  it('opens on the inbox, and reads no other tab, where the person has it', async () => {
    const m = await opened({ mode: undefined, modules: ['dashboards'] })
    expect(m.find('alert-row-x1')).not.toBeNull()
    expect(drawn(m)).toEqual([])
  })
})
