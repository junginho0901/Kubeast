import { afterEach, describe, expect, it, vi } from 'vitest'

// The label reads a panel's frame makes for its filters: none without a filter, one per store with one, and none shared
// between a filter's names and a dashboard that has none. The read of the panel itself and the stores are replaced.

const state = vi.hoisted(() => ({
  asked: [] as Array<Record<string, unknown>>,
  metrics: vi.fn(),
  logs: vi.fn(),
}))

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./strings', () => ({}))
vi.mock('./screenHooks', () => ({
  useAfter: () => false,
  useNearScreen: () => [{ current: null }, true],
  usePageVisible: () => true,
  useWidth: () => [{ current: null }, 800],
}))
vi.mock('./WhyEmpty', () => ({ default: () => null }))
vi.mock('./usePanelResult', () => ({ usePanelResult: (requests: Array<Record<string, unknown>>) => { state.asked = requests; return { result: null, loading: false, refreshing: false, unavailable: false } } }))
vi.mock('./useLogStore', () => ({ useLogStore: () => 'loki' }))
vi.mock('./useTraceStore', () => ({ useTraceStore: () => 'tempo' }))
vi.mock('@/hooks/useObsSources', async () => {
  const { obsSourcesOf } = await import('@/utils/obsSources')
  const features = { prometheus: { enabled: true }, logSearch: { enabled: true, clusters: ['kind-a'], labels: { namespace: 'ns_of_app', pod: 'pod', container: 'container' } } }
  return { useObsSources: () => obsSourcesOf({ cluster: 'kind-a', features: features as never, prometheus: { available: true }, permissionsReady: true, can: () => true }) }
})
vi.mock('./exemplars', async (importActual) => ({ ...(await importActual<Record<string, unknown>>()), useExemplars: () => null }))
vi.mock('./panels/bodies', () => ({ PANEL_BODIES: new Proxy({}, { get: () => () => null }) }))
vi.mock('./api', async (importActual) => {
  const real = await importActual<{ queryApi: Record<string, unknown> }>()
  return { ...real, queryApi: { ...real.queryApi, labels: state.metrics, logLabels: state.logs } }
})

import { createElement, act } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { environmentManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { mount, type Mounted } from './renderTest'
import PanelFrame from './PanelFrame'
import { dashboardQueries } from './queries'

// node has no window: without this TanStack Query sets no timer, and no read would be asked again
environmentManager.setIsServer(() => false)

let mounted: Mounted | null = null
afterEach(async () => {
  vi.useRealTimers()
  await mounted?.unmount()
  mounted = null
  state.asked = []
  state.metrics.mockReset()
  state.logs.mockReset()
})

const panel = { kind: 'timeseries', queries: [{ refId: 'A', expr: 'up' }, { refId: 'B', store: 'loki', expr: 'sum(count_over_time({app="a"}[1m]))' }] }
const metricOnly = { kind: 'timeseries', queries: [{ refId: 'A', expr: 'up' }] }
const links = (filters: unknown[]) => ({ rowEnv: { nav: { offered: ['loki'], from: 'prometheus', metrics: false, range: { fromMs: 0, toMs: 3_600_000 }, stepMs: 60_000, filters } } })
interface Opts { panel?: unknown; ctx?: Record<string, unknown>; actions?: unknown }
const frame = async (adhoc: unknown[], opts: Opts = {}) => {
  mounted = await mount(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(PanelFrame, {
    name: 'p1', panel: opts.panel ?? panel, title: 'T', actions: opts.actions,
    ctx: { cluster: 'kind-a', fromMs: 0, toMs: 3_600_000, adhoc, ...opts.ctx, scope: { variables: [], fromMs: 0, toMs: 3_600_000 } },
  } as never))))
  await settle()
  return mounted
}
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await act(async () => {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(5)
    else await new Promise<void>((done) => setTimeout(done, 5))
  })
}
const exprs = () => state.asked.map((r) => r.expr)
const f = (key: string, operator = '=') => ({ key, operator, value: 'v' })
const never = () => new Promise(() => {})
const refused = () => Promise.reject({ response: { status: 403 } })
const values = (v: string[]) => async () => ({ available: true, values: v })
const NOTICE = 'dashboards.panel.filterNamesUnread'

describe('the label names a panel reads for its filters', () => {
  it('reads none without a filter', async () => {
    await frame([])
    expect(exprs()).toEqual(['up', 'sum(count_over_time({app="a"}[1m]))'])
    expect(state.metrics).not.toHaveBeenCalled()
    expect(state.logs).not.toHaveBeenCalled()
  })
  it('reads the log store only for a filter the metrics know by that name', async () => {
    state.logs.mockImplementation(values(['app']))
    await frame([f('pod')])
    expect(state.metrics).not.toHaveBeenCalled()
    expect(state.logs).toHaveBeenCalledTimes(1)
    expect(exprs()).toEqual(['up{pod="v"}', 'sum(count_over_time({app="a"} | pod="v"[1m]))'])
  })
  it('asks the metrics store for the values of that one label, however many labels it has', async () => {
    state.metrics.mockImplementation(values([]))
    state.logs.mockImplementation(values(['app', 'ns_of_app']))
    await frame([f('ns_of_app')])
    expect(state.metrics).toHaveBeenCalledTimes(1)
    expect(state.metrics.mock.calls[0][1]).toMatchObject({ label: 'ns_of_app' })
    expect(state.logs).toHaveBeenCalledTimes(1)
    expect(exprs()).toEqual(['up{namespace="v"}', 'sum(count_over_time({app="a",ns_of_app="v"}[1m]))'])
  })
  it('keeps the name where the label has values', async () => {
    state.metrics.mockImplementation(values(['shop']))
    state.logs.mockImplementation(values(['app', 'ns_of_app']))
    await frame([f('ns_of_app')])
    expect(exprs()[0]).toBe('up{ns_of_app="v"}')
  })
  it('uses the names of a cut list of stream labels without a notice', async () => {
    state.logs.mockResolvedValue({ values: ['app'], truncated: true })
    const m = await frame([f('pod')])
    expect(exprs()[1]).toBe('sum(count_over_time({app="a"} | pod="v"[1m]))')
    expect(m.text()).not.toContain(NOTICE)
  })
  it('writes the filters as chosen and says so when the names cannot be read', async () => {
    state.metrics.mockImplementation(refused)
    state.logs.mockImplementation(refused)
    const m = await frame([f('ns_of_app')])
    expect(exprs()).toEqual(['up{ns_of_app="v"}', 'sum(count_over_time({app="a",ns_of_app="v"}[1m]))'])
    expect(m.text()).toContain(NOTICE)
  })
  it('says so when the log store lists no label: a != may then leave nothing out', async () => {
    state.logs.mockImplementation(values([]))
    const m = await frame([f('pod', '!=')])
    expect(exprs()[1]).toBe('sum(count_over_time({app="a",pod!="v"}[1m]))')
    expect(m.text()).toContain(NOTICE)
  })
  it('waits for a link\'s names nowhere and says nothing of their failure', async () => {
    state.logs.mockImplementation(never)
    await frame([f('pod')], { panel: metricOnly, actions: links([f('pod')]) })
    expect(exprs()).toEqual(['up{pod="v"}'])
    await mounted?.unmount()
    state.logs.mockImplementation(refused)
    const m = await frame([f('pod')], { panel: metricOnly, actions: links([f('pod')]) })
    expect(exprs()).toEqual(['up{pod="v"}'])
    expect(m.text()).not.toContain(NOTICE)
  })
  it('gives up on its own names after a few seconds, asks no second time, and says it is reading until then', async () => {
    vi.useFakeTimers()
    state.logs.mockImplementation(never)
    const m = await frame([f('pod')])
    expect(exprs()).toEqual([])
    expect(m.find('panel-waiting')).not.toBeNull()
    expect(m.text()).toContain('dashboards.panel.loading')
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    await settle()
    expect(exprs()).toEqual(['up{pod="v"}', 'sum(count_over_time({app="a",pod="v"}[1m]))'])
    expect(m.text()).toContain(NOTICE)
    expect(state.logs).toHaveBeenCalledTimes(1)
  })
  it('still says there is no store on a cluster without one', async () => {
    const m = await frame([f('pod')], { panel: { kind: 'table', queries: [{ refId: 'A', store: 'tempo', expr: '{}' }] }, actions: links([f('pod')]) })
    expect(m.find('panel-no-store')).not.toBeNull()
  })
  it('rewrites on several clusters only a name none of them has, and reads no log store', async () => {
    state.metrics.mockImplementation(async (cluster: string) => ({ available: true, values: cluster === 'kind-a' ? [] : ['shop'] }))
    await frame([f('ns_of_app')], { ctx: { clusters: [{ id: 'kind-a', name: 'a' }, { id: 'kind-b', name: 'b' }] } })
    expect(state.metrics).toHaveBeenCalledTimes(2)
    expect(state.logs).not.toHaveBeenCalled()
    expect(exprs().slice(0, 2)).toEqual(['up{ns_of_app="v"}', 'up{ns_of_app="v"}'])
  })
  it('hands the explanation the names it was told', async () => {
    state.metrics.mockImplementation(values([]))
    state.logs.mockImplementation(values(['app']))
    const explain = vi.fn()
    const m = await frame([f('ns_of_app')], { actions: { explain } })
    await m.click(m.find('panel-menu'))
    await m.click(m.find('panel-menu-explain'))
    expect(explain.mock.lastCall?.[0]).toBeUndefined()
    expect(explain.mock.lastCall?.[1].filterLabels.metricsLack.get('')).toEqual(new Set(['ns_of_app']))
    expect(explain.mock.lastCall?.[1]).toMatchObject({ logStore: 'loki', traceStore: 'tempo' })
  })
  const later = async (ms: number) => {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    await settle()
  }
  it('asks a failed read again once a minute, and writes the names when it answers', async () => {
    vi.useFakeTimers()
    state.metrics.mockImplementationOnce(never).mockImplementation(values([]))
    state.logs.mockImplementation(values(['app', 'ns_of_app']))
    const m = await frame([f('ns_of_app')], { panel: metricOnly })
    await later(5_000)
    expect(exprs()).toEqual(['up{ns_of_app="v"}'])
    await later(30_000)
    expect(state.metrics).toHaveBeenCalledTimes(1)
    await later(60_000)
    expect(state.metrics).toHaveBeenCalledTimes(2)
    expect(exprs()).toEqual(['up{namespace="v"}'])
    expect(m.text()).not.toContain(NOTICE)
  })
  it('asks a refused read only once', async () => {
    vi.useFakeTimers()
    state.logs.mockImplementation(refused)
    await frame([f('pod')])
    await later(200_000)
    expect(state.logs).toHaveBeenCalledTimes(1)
  })
  it('sends no read for a panel that left while it waited for its turn', async () => {
    // one promise for all six: an earlier test's read may still hold a place, so a held one can be waiting too
    let open = () => {}
    const gate = new Promise<void>((done) => { open = done })
    const held = Array.from({ length: 6 }, () => dashboardQueries.run(() => gate))
    state.logs.mockImplementation(values(['app']))
    await frame([f('pod')])
    await mounted?.unmount()
    mounted = null
    open()
    await Promise.all(held)
    await settle()
    expect(state.logs).not.toHaveBeenCalled()
  })
})
