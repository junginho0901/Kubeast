import { afterEach, describe, expect, it, vi } from 'vitest'

// The time buttons of the view page: forward on a range that ends at now changes nothing (the address keeps naming now,
// so the refresh goes on), back writes the moved range, a hidden time picker draws none of the range controls, and the
// picker is given the dashboard's week start and fiscal year. The page runs in react-dom with the parts under it
// replaced, as viewPageRender.test.ts does.

const seen = vi.hoisted(() => ({
  pickerProps: null as null | Record<string, unknown>,
  frames: [] as Array<Record<string, unknown>>,
  editorContext: null as null | Record<string, unknown>,
  spec: {} as Record<string, unknown>,
  search: '',
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./panels/useNavSources', () => ({ useNavSources: () => ({ offered: [], metrics: false }) }))
vi.mock('./PanelFrame', () => ({ default: (props: Record<string, unknown>) => { seen.frames.push(props); return null } }))
vi.mock('./RefreshControls', () => ({ default: () => null }))
vi.mock('./TimeRangePicker', () => ({ default: (props: Record<string, unknown>) => { seen.pickerProps = props; return null } }))
vi.mock('./VariablesBar', () => ({ default: () => null }))
vi.mock('./ViewMenu', () => ({ default: () => null }))
vi.mock('@/components/ui/Dialog', () => ({ Dialog: (props: { children?: unknown }) => props.children ?? null }))
vi.mock('./ExportDialog', () => ({ default: () => null }))
vi.mock('./AlertLaneStrip', () => ({ default: () => null }))
vi.mock('./ai/StarterQuestions', () => ({ default: () => null }))
vi.mock('./api', () => ({ dashboardsApi: { get: async () => ({ dashboard: dashboard(), visibility: 'shared', owner_user_id: 'u', created_at: '', updated_at: '' }) } }))
vi.mock('@/services/api', () => ({ api: { me: async () => ({ email: 'a@b.c', permissions_matrix: { 'kind-a': ['resource.dashboard.read', 'resource.dashboard.write'] } }) } }))
vi.mock('./edit/PanelEditor', () => ({ default: (props: Record<string, unknown>) => { seen.editorContext = props.context as Record<string, unknown>; return null } }))
vi.mock('@/contexts/ClusterContext', () => ({ useCluster: () => ({ currentCluster: 'kind-a' }) }))
vi.mock('@/hooks/useAccessibleClusterSelection', () => ({ useClusterList: () => ({ data: [], isFetched: true }) }))
vi.mock('./useGrafanaAnnotations', () => import('./noGrafanaAnnotations'))
vi.mock('./useProbeStoresOff', () => ({ useProbeStoresOff: () => ({ logs: false, traces: false }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useClusterFeatures: () => ({ data: undefined }), useAIState: () => 'off' }))
vi.mock('@/hooks/useAIContext', () => ({ useAIContext: () => undefined }))
vi.mock('@/utils/floatingChatDraft', () => ({ openFloatingChatWith: () => undefined }))

function dashboard() {
  return {
    apiVersion: 'v1', kind: 'Dashboard',
    metadata: { id: 'd-1', title: 'Ops', version: 1, scope: { cluster: 'kind-a' } },
    spec: {
      time: { from: 'now-1h', to: 'now' }, refresh: '', variables: [],
      panels: { p1: { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', expr: 'up' }] } },
      layout: { items: [{ panel: 'p1', x: 0, y: 0, w: 12, h: 6 }] },
      ...seen.spec,
    },
  }
}

import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

import { mount, type Mounted } from './renderTest'
import DashboardViewPage from './DashboardViewPage'
import { parseTime } from './timeRange'

let mounted: Mounted | null = null
afterEach(async () => {
  await mounted?.unmount()
  mounted = null
  seen.pickerProps = null
  seen.frames = []
  seen.editorContext = null
  seen.spec = {}
  seen.search = ''
})

function Where() {
  seen.search = useLocation().search
  return null
}

async function view() {
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: ['/dashboards/d-1'] },
    createElement(Where), createElement(Routes, null, createElement(Route, { path: '/dashboards/:id', element: createElement(DashboardViewPage) })))))
  await mounted.settle()
  return mounted
}

describe('the time buttons of the view page', () => {
  it('forward on a range that already ends at now writes nothing to the address', async () => {
    const m = await view()
    await m.click(m.find('dashboard-range-forward'))
    expect(seen.search).toBe('')
  })

  it('back writes the moved range as milliseconds', async () => {
    const m = await view()
    await m.click(m.find('dashboard-range-back'))
    const q = new URLSearchParams(seen.search)
    expect(Number(q.get('to')) - Number(q.get('from'))).toBeGreaterThan(3_500_000)
    expect(Number(q.get('to'))).toBeLessThan(Date.now() - 1_700_000)
  })

  it('zoom out on a range that ends at now ends at now and does not reach into the future', async () => {
    const m = await view()
    const before = Date.now()
    await m.click(m.find('dashboard-range-zoom-out'))
    const q = new URLSearchParams(seen.search)
    expect(Number(q.get('to'))).toBeLessThanOrEqual(Date.now())
    expect(Number(q.get('to'))).toBeGreaterThanOrEqual(before - 5000)
    expect(Number(q.get('to')) - Number(q.get('from'))).toBeGreaterThan(7_100_000)
  })

  it('a hidden time picker draws neither the picker nor the range buttons', async () => {
    seen.spec = { hideTimePicker: true }
    const m = await view()
    expect(seen.pickerProps).toBeNull()
    expect(m.find('dashboard-time-nudge')).toBeNull()
    expect(m.find('dashboard-range-back')).toBeNull()
  })

  // what the panels are asked to read: the range the page worked out
  const readRange = () => {
    const ctx = seen.frames[seen.frames.length - 1].ctx as { fromMs: number; toMs: number }
    return { fromMs: ctx.fromMs, toMs: ctx.toMs }
  }

  it('the panels read a range that ends the dashboard\'s now delay behind now', async () => {
    seen.spec = { nowDelay: '10m' }
    await view()
    expect(Date.now() - readRange().toMs).toBeGreaterThan(590_000)
    expect(Date.now() - readRange().toMs).toBeLessThan(610_000)
  })

  it('the panels read a week from the dashboard\'s week start and a fiscal year from its first month', async () => {
    seen.spec = { time: { from: 'now/w', to: 'now' }, weekStart: 'monday' }
    await view()
    expect(readRange().fromMs).toBe(parseTime('now/w', readRange().toMs, false, '', { weekStart: 'monday' }))
    expect(readRange().fromMs).not.toBe(parseTime('now/w', readRange().toMs, false, ''))
    await mounted?.unmount()
    seen.frames = []
    seen.spec = { time: { from: 'now/fy', to: 'now' }, fiscalYearStartMonth: 3 }
    await view()
    expect(readRange().fromMs).toBe(parseTime('now/fy', readRange().toMs, false, '', { fiscalYearStartMonth: 3 }))
    expect(readRange().fromMs).not.toBe(parseTime('now/fy', readRange().toMs, false, ''))
  })

  it('the panel editor opened from the view is given the dashboard\'s week start, fiscal year and now delay', async () => {
    seen.spec = { weekStart: 'monday', fiscalYearStartMonth: 3, nowDelay: '10m' }
    const m = await view()
    const { act } = await import('react')
    const actions = seen.frames[seen.frames.length - 1].actions as { edit?: () => void }
    await act(async () => { actions.edit!() })
    await m.settle()
    expect(seen.editorContext?.timeSpec).toEqual({ weekStart: 'monday', fiscalYearStartMonth: 3, nowDelay: '10m' })
  })

  it('the picker is given the week start and the fiscal year of the dashboard', async () => {
    seen.spec = { weekStart: 'monday', fiscalYearStartMonth: 3 }
    await view()
    expect(seen.pickerProps?.timeOpts).toEqual({ weekStart: 'monday', fiscalYearStartMonth: 3 })
  })
})
