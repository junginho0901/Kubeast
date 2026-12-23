import { describe, expect, it, vi } from 'vitest'

import { outOfScopeBeside, panelShown, panelShownStore, panelState, type PanelShown } from './panelState'
import { dashboardLayer, type DashboardAbout } from './dashboardLayer'
import type { PanelRead } from './usePanelResult'
import type { PanelResult } from './panels/common'
import type { Frame } from './queries'

// A panel's read in one state, which its own line and the floating chat both take, and what a dashboard tells the
// floating chat of its panels: the states as the panels say them, the metric names outside the person's namespaces
// only as the server named them, and no count of an answer a panel did not draw.

const frame = (name: string): Frame => ({ refId: 'A', name, labels: {}, times: [1, 2], values: [1, 2] })
const result = (over: Partial<PanelResult> = {}): PanelResult => ({ frames: [], moreSeries: 0, logs: [], logsTruncated: false, ...over })
const read = (over: Partial<PanelRead> = {}): PanelRead => ({ result: null, loading: false, refreshing: false, unavailable: false, ...over })
const refusal = (status: number, detail: string, headers: Record<string, string> = {}) => ({ response: { status, headers, data: { detail } } })

describe('a query the metrics store stopped at its limit', () => {
  const stopped = refusal(422, 'the metrics store stopped this query at its limit: it took longer than the store\'s time limit.')

  it('is too_heavy, with the server\'s words as its reason, for a panel and for the floating chat', () => {
    expect(panelState(read({ error: stopped }))).toBe('too_heavy')
    expect(panelShown(read({ error: stopped }), 'CPU', 'timeseries')).toMatchObject({ state: 'too_heavy', reason: expect.stringContaining('stopped this query') })
  })

  it('is no other state: a refusal, a limit and a failure keep theirs', () => {
    expect([429, 403, 502].map((status) => panelState(read({ error: refusal(status, 'x') })))).toEqual(['limited', 'refused', 'failed'])
  })
})

describe('the state of a read', () => {
  it('says each state in the order the panel draws them', () => {
    const reads = [
      read({ loading: true }),
      read({ error: refusal(429, 'too many dashboard queries', { 'retry-after': '2' }) }),
      read({ error: refusal(403, 'You do not hold resource.prometheus.read') }),
      read({ error: new Error('timeout') }),
      read({ unavailable: true, result: result() }),
      read({ result: result({ outOfScope: ['node_load1'] }) }),
      read({ result: result() }),
      read({ result: result({ frames: [frame('a')] }) }),
      // a refresh that failed keeps the answer drawn and says so (panelRefresh.test.ts); past the limit it keeps its
      // own state, and a refusal shows in place of the answer
      read({ result: result({ frames: [frame('a')] }), readAt: 1, error: new Error('timeout') }),
      read({ result: result({ frames: [frame('a')] }), readAt: 1, error: refusal(429, 'too many') }),
      read({ result: result({ frames: [frame('a')] }), readAt: 1, error: refusal(403, 'You do not hold resource.prometheus.read') }),
    ]
    expect(reads.map((r) => panelState(r))).toEqual(['loading', 'limited', 'refused', 'failed', 'no_prometheus', 'out_of_scope', 'no_data', 'shown', 'refresh_failed', 'limited', 'refused'])
  })

  it('tells of an answer only what the panel says of it', () => {
    expect(panelShown(read({ error: refusal(429, 'too many dashboard queries', { 'retry-after': '2.2' }) }), 'CPU', 'stat'))
      .toEqual({ title: 'CPU', kind: 'stat', state: 'limited', reason: 'too many dashboard queries', retry_after_s: 3 })
    expect(panelShown(read({ error: refusal(429, 'too many log searches: 20 per minute') }), 'Logs', 'logs'))
      .toEqual({ title: 'Logs', kind: 'logs', state: 'limited', reason: 'too many log searches: 20 per minute' })
    expect(panelShown(read({ result: result({ outOfScope: ['node_load1', 'node_load5'] }) }), 'Load', 'timeseries'))
      .toEqual({ title: 'Load', kind: 'timeseries', state: 'out_of_scope', out_of_scope: ['node_load1', 'node_load5'] })
    expect(panelShown(read({ result: result({ frames: [frame('a'), frame('b')], moreSeries: 4, outOfScope: ['node_load1'] }) }), 'Mixed', 'timeseries'))
      .toEqual({ title: 'Mixed', kind: 'timeseries', state: 'shown', series: 2, more_series: 4, out_of_scope: ['node_load1'] })
    const lines = [{ ts: '2026-12-04T00:00:00Z', namespace: 'web', pod: 'web-1', container: 'app', line: 'x' }]
    expect(panelShown(read({ result: result({ logs: lines }) }), 'Errors', 'logs')).toEqual({ title: 'Errors', kind: 'logs', state: 'shown', log_lines: 1 })
    for (const r of [read({ loading: true }), read({ result: result() }), read({ error: new Error('timeout') })]) {
      const told = panelShown(r, 'X', 'stat')
      for (const key of ['series', 'more_series', 'log_lines', 'out_of_scope']) expect(told).not.toHaveProperty(key)
    }
  })

  it('names beside a panel that drew something the names it read outside the namespaces, and none beside one that drew nothing', () => {
    expect(outOfScopeBeside(result({ frames: [frame('a')], outOfScope: ['node_load1'] }))).toEqual(['node_load1'])
    expect(outOfScopeBeside(result({ outOfScope: ['node_load1'] }))).toEqual([])
    expect(outOfScopeBeside(null)).toEqual([])
  })
})

describe('the panels a dashboard holds for its floating chat layer', () => {
  it('changes, and calls its listeners, only when a panel says something new', () => {
    const store = panelShownStore()
    const listener = vi.fn()
    const stop = store.subscribe(listener)
    const first = store.snapshot()
    store.tell('a', { title: 'A', kind: 'stat', state: 'loading' })
    const second = store.snapshot()
    store.tell('a', { title: 'A', kind: 'stat', state: 'loading' })
    expect(store.snapshot()).toBe(second)
    store.tell('b', null)
    expect([listener.mock.calls.length, first === second]).toEqual([1, false])
    store.tell('a', { title: 'A', kind: 'stat', state: 'out_of_scope', out_of_scope: ['node_load1'] })
    store.tell('a', null)
    expect([listener.mock.calls.length, store.snapshot()]).toEqual([3, {}])
    stop()
    store.tell('c', { title: 'C', kind: 'text', state: 'text' })
    expect(listener).toHaveBeenCalledTimes(3)
  })
})

describe('what a dashboard tells the floating chat', () => {
  const about = (over: Partial<DashboardAbout> = {}): DashboardAbout => ({
    id: 'd-7f3a', title: 'Web RED', cluster: 'kind-a', from: 'now-1h', to: 'now', fromMs: 1000, toMs: 2000, panels: 5, state: 'shown', ...over,
  })

  it('says the dashboard before its panels while its range or variables are not read', () => {
    expect(dashboardLayer(about({ state: 'variables_loading' }), {})).toEqual({
      source: 'base', summary: 'Dashboard Web RED on kind-a · reading its variables',
      data: { screen: 'dashboard', dashboard_id: 'd-7f3a', title: 'Web RED', cluster: 'kind-a', state: 'variables_loading', range: { from: 'now-1h', to: 'now', from_ms: 1000, to_ms: 2000 }, panels_total: 5 },
    })
    const invalid = dashboardLayer(about({ state: 'range_invalid', fromMs: undefined, toMs: undefined }), {})
    expect(invalid.summary).toBe('Dashboard Web RED on kind-a · its time range could not be read')
    expect(invalid.data?.range).toEqual({ from: 'now-1h', to: 'now' })
    expect(invalid.data).not.toHaveProperty('panels')
  })

  it('S4 4-7 · S8 8-3 · 8-10: tells how a time series treats its unfinished last interval, the inspector\'s counts and the pinned values', () => {
    const panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], options: { showPartialData: false }, ext: { pins: { variable: 'pod', values: ['a', 'b'] } } } as never
    const requests = [{ kind: 'prometheus', refId: 'A' }, { kind: 'skipped', refId: 'B' }]
    const r = result({ frames: [frame('x'), frame('y')], took: { A: 120 } })
    const shown = panelShown(read({ result: r }), 'CPU', 'timeseries', requests, panel)
    expect(shown).toMatchObject({
      state: 'shown', partial_interval: 'hidden',
      inspect: { queries: 2, sent: 1, series: 2, points: 4, lines: 0, traces: 0, slowest_ms: 120, total_ms: 120 },
      pinned: { variable: 'pod', values: ['a', 'b'] },
    })
    const long = panelShown(read({ result: r }), 'CPU', 'timeseries', undefined, { kind: 'timeseries', queries: [], ext: { pins: { variable: 'pod', values: ['x'.repeat(500), 'b'] } } } as never)
    expect((long.pinned as { values: string[] }).values[0]).toHaveLength(100)
    // nothing to say, nothing told: every query sent and no slow or big read, the option at its default, no pins
    const calm = panelShown(read({ result: r }), 'CPU', 'timeseries', [{ kind: 'prometheus', refId: 'A' }], { kind: 'timeseries', queries: [] } as never)
    expect(calm).not.toHaveProperty('inspect')
    expect(calm).not.toHaveProperty('partial_interval')
    expect(calm).not.toHaveProperty('pinned')
    const slow = panelShown(read({ result: result({ frames: [frame('x')], took: { A: 2500 } }) }), 'CPU', 'timeseries', [{ kind: 'prometheus', refId: 'A' }], { kind: 'timeseries', queries: [] } as never)
    expect(slow.inspect).toMatchObject({ sent: 1, slowest_ms: 2500 })
    const plain = panelShown(read({ result: r }), 'CPU', 'timeseries', undefined, { kind: 'timeseries', queries: [] } as never)
    expect(plain).not.toHaveProperty('inspect')
    expect(plain).not.toHaveProperty('pinned')
    expect(panelShown(read({ result: r }), 'Stat', 'stat', requests, { kind: 'stat', queries: [] } as never)).not.toHaveProperty('partial_interval')
    expect(panelShown(read({}), 'CPU', 'timeseries', requests, panel)).not.toHaveProperty('inspect')
  })

  it('S4 4-7: says once, in the head, that the last interval of a time series is unfinished when the range ends at now', () => {
    const cpu: PanelShown = { title: 'CPU', kind: 'timeseries', state: 'shown', series: 1 }
    expect(dashboardLayer(about({ to: 'now' }), { cpu }).data).toMatchObject({ last_interval_partial: true })
    // a range that ended before now, a panel that left the interval out, a panel that is no time series or draws nothing: nothing to say
    expect(dashboardLayer(about({ to: 'now-1h' }), { cpu }).data).not.toHaveProperty('last_interval_partial')
    expect(dashboardLayer(about({ to: '2026-12-17T10:00:00Z' }), { cpu }).data).not.toHaveProperty('last_interval_partial')
    expect(dashboardLayer(about({ to: 'now' }), { cpu: { ...cpu, partial_interval: 'hidden' } }).data).not.toHaveProperty('last_interval_partial')
    expect(dashboardLayer(about({ to: 'now' }), { stat: { title: 'S', kind: 'stat', state: 'shown' } }).data).not.toHaveProperty('last_interval_partial')
    expect(dashboardLayer(about({ to: 'now' }), { cpu: { ...cpu, state: 'no_data' } }).data).not.toHaveProperty('last_interval_partial')
    // one drawn panel is enough, a hidden one beside it does not take it back
    expect(dashboardLayer(about({ to: 'now' }), { cpu, other: { ...cpu, partial_interval: 'hidden' } }).data).toMatchObject({ last_interval_partial: true })
  })

  it('tells each panel on the page as it says itself, a panel outside the namespaces with the names the server sent', () => {
    const panels: Record<string, PanelShown> = {
      cpu: { title: 'CPU', kind: 'timeseries', state: 'shown', series: 3 },
      load: { title: 'Load', kind: 'stat', state: 'out_of_scope', out_of_scope: ['node_load1'] },
      mem: { title: 'Memory', kind: 'gauge', state: 'loading' },
      net: { title: 'Network', kind: 'timeseries', state: 'not_read' },
    }
    const layer = dashboardLayer(about(), panels)
    expect(layer.summary).toBe('Dashboard Web RED on kind-a · 4 of 5 panels on the page: 1 shown, 1 outside your namespaces, 1 reading, 1 not read yet (off the screen)')
    expect(layer.data).toMatchObject({ panels_on_page: 4, panel_states: { shown: 1, out_of_scope: 1, loading: 1, not_read: 1 } })
    expect(layer.data?.panels).toEqual([
      { name: 'cpu', title: 'CPU', kind: 'timeseries', state: 'shown', series: 3 },
      { name: 'load', title: 'Load', kind: 'stat', state: 'out_of_scope', out_of_scope: ['node_load1'] },
      { name: 'mem', title: 'Memory', kind: 'gauge', state: 'loading' },
      { name: 'net', title: 'Network', kind: 'timeseries', state: 'not_read' },
    ])
  })
})
