import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./consoleReads', async (orig) => ({ ...(await orig<typeof import('./consoleReads')>()), readTimeline: vi.fn(), readCalls: vi.fn() }))

import en from '@/i18n/locales/en.json'
import { client as api } from '@/services/api/client'
import { readIssues } from './consoleReads'
import type { AlertInboxItem } from '@/services/api/alertInbox'
import type { TimelineResult } from '@/services/api/types'
import { addDashboardsStrings } from '../strings'
import type { DashboardSummary, Panel } from '../model'
import type { Frame } from '../queries'
import type { PanelProps } from './common'
import { AlertRows } from './AlertListPanel'
import { DashRows } from './DashListPanel'
import { AnnoRows } from './AnnoListPanel'
import NodeGraphPanel, { GraphDrawing } from './NodeGraphPanel'
import AnnoListPanel from './AnnoListPanel'
import DashListPanel from './DashListPanel'
import DatagridPanel from './DatagridPanel'
import { annoRows } from './annoList'
import { annoListOptions, graphWindow } from './listKinds'
import { columnLetter, gridOf, GRID_COLUMNS_MAX, GRID_ROWS_MAX, sortedRows } from './datagrid'
import { edgeLook, edgePath, endId, graphShown, layoutOf, MAX_LAYERS } from './nodeGraph'
import type { CallEdge, CallsAnswer } from './consoleReads'

const i18n = i18next.createInstance()
beforeAll(async () => {
  await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
  addDashboardsStrings(i18n)
})

const draw = (el: ReactElement): string => renderToStaticMarkup(createElement(I18nextProvider, { i18n }, createElement(MemoryRouter, null, el)))
const attr = (html: string, name: string) => [...html.matchAll(new RegExp(`${name}="([^"]*)"`, 'g'))].map((m) => m[1])

const alert = (id: string, status: AlertInboxItem['status'], extra: Partial<AlertInboxItem> = {}): AlertInboxItem => ({
  id, cluster: 'c', fingerprint: id, alertname: `Alert ${id}`, severity: 'critical', namespace: 'web', labels: {}, summary: '', status,
  starts_at: '2026-12-09T00:00:00Z', resolved_at: null, first_received_at: '', last_received_at: '', received_count: 1, acknowledged: false, acked_by: '', acked_at: null,
  assignee: '', done: false, done_by: '', done_at: null, investigation: null, ...extra,
})

describe('the alert list', () => {
  it('lists each alert with its state in words and a link to that alert in the inbox, and says how many more there are', () => {
    const html = draw(createElement(AlertRows, { items: [alert('a/1', 'firing'), alert('b', 'resolved')], total: 9 }))
    expect(attr(html, 'data-status')).toEqual(['firing', 'resolved'])
    expect(html).toContain('>Firing<')
    expect(html).toContain('>Resolved<')
    // with the alert's cluster, so the console is on it when the inbox draws
    expect(attr(html, 'href')).toEqual(['/alerts?alert=a%2F1&amp;cluster=c', '/alerts?alert=b&amp;cluster=c'])
    expect(html).toContain('2 of 9 shown')
    expect(html).toContain('Alert a/1')
  })

  it('draws no "more" line when every alert is listed', () => {
    expect(draw(createElement(AlertRows, { items: [alert('a', 'stale')], total: 1 }))).not.toContain('alertlist-more')
  })
})

describe('the dashboard list', () => {
  const row = (id: string, title: string, extra: Partial<DashboardSummary> = {}): DashboardSummary => ({ id, name: id, title, folder: '', tags: [], scope: { cluster: '*' }, visibility: 'shared', owner_user_id: 'u', version: 1, updated_at: '', ...extra })
  it('links each dashboard by its id, with its folder and tags', () => {
    const html = draw(createElement(DashRows, { items: [row('d 1', 'CPU', { folder: 'ops', tags: ['a', 'b'] }), row('d2', '')], more: true }))
    expect(attr(html, 'href')).toEqual(['/dashboards/d%201', '/dashboards/d2'])
    expect(html).toContain('>ops<')
    expect(html).toContain('a, b')
    // a dashboard with no title is named by its name
    expect(html).toContain('>d2<')
    expect(html).toContain('dashlist-more')
  })
})

describe('the annotations list', () => {
  const timeline: TimelineResult = {
    events: [
      { timestamp: '2026-12-09T01:00:00Z', type: 'Warning', reason: 'BackOff', message: 'restarting', source: 'kubelet', resource: { kind: 'Pod', name: 'p', namespace: 'web' }, involved_object: { kind: 'Pod', name: 'p', namespace: 'web' }, count: 3, first_seen: '2026-12-09T01:00:00Z', last_seen: '2026-12-09T01:30:00Z' },
      { timestamp: '2026-12-09T00:10:00Z', type: 'Normal', reason: 'Pulled', message: 'ok', source: 'kubelet', resource: { kind: 'Pod', name: 'q', namespace: 'web' }, involved_object: { kind: 'Pod', name: 'q', namespace: 'web' }, count: 1, first_seen: '2026-12-09T00:10:00Z', last_seen: '2026-12-09T00:10:00Z' },
    ],
    rollout_history: [{ kind: 'Deployment', name: 'web', namespace: 'web', revision: 4, change_cause: null, created_at: '2026-12-09T01:10:00Z', images: ['web:2'], replicas: 3 }],
    summary: { total_events: 2, normal_count: 1, warning_count: 1, time_range: { start: '', end: '' } },
  }
  const from = Date.parse('2026-12-09T00:00:00Z')
  const to = Date.parse('2026-12-09T02:00:00Z')
  const opts = (o: Record<string, unknown> = {}) => annoListOptions({ kind: 'annolist', options: o })

  it('merges events and rollouts newest first and cuts at the limit', () => {
    const rows = annoRows(timeline, opts(), from, to)
    expect(rows.map((r) => [r.kind, r.title])).toEqual([['event', 'BackOff'], ['rollout', '#4'], ['event', 'Pulled']])
    expect(annoRows(timeline, opts({ limit: 2 }), from, to)).toHaveLength(2)
  })

  it('leaves the rollouts out when asked or when one type of event is asked for, and keeps to the range when asked', () => {
    expect(annoRows(timeline, opts({ showRollouts: false }), from, to).map((r) => r.kind)).toEqual(['event', 'event'])
    expect(annoRows(timeline, opts({ type: 'Warning' }), from, to).map((r) => r.kind)).toEqual(['event', 'event'])
    expect(annoRows(timeline, opts({ onlyInTimeRange: true }), Date.parse('2026-12-09T01:05:00Z'), to).map((r) => r.title)).toEqual(['BackOff', '#4'])
  })

  it('writes the kind in words with the warning in the warning colour as the second sign', () => {
    const html = draw(createElement(AnnoRows, { rows: annoRows(timeline, opts(), from, to) }))
    expect(attr(html, 'data-tone')).toEqual(['warning', 'normal', 'normal'])
    expect(html).toContain('>Warning<')
    expect(html).toContain('>Rollout<')
    expect(html).toContain('badge-warning')
    expect(html).toContain('Deployment/web (web)')
  })
})

const end = (name: string, extra: Record<string, unknown> = {}) => ({ id: `ns/Deployment/${name}`, namespace: 'ns', kind: 'Deployment', name, ...extra })
const edge = (from: string, to: string, extra: Partial<CallEdge> = {}): CallEdge => ({ from: end(from), to: end(to), sources: ['traces'], requests: 100, errors: 0, error_ratio: 0, ...extra })
const answer = (edges: CallEdge[], extra: Partial<CallsAnswer> = {}): CallsAnswer => ({ available: true, sources: [], paths: [], suspects: [], edges, edges_total: edges.length, ...extra })

describe('the node graph', () => {
  it('puts the callers left of what they call, one layer a step of the chain', () => {
    const g = layoutOf(answer([edge('web', 'api'), edge('api', 'db'), edge('web', 'cache')]), { errorsOnly: false })
    const layer = Object.fromEntries(g.nodes.map((n) => [n.label, n.layer]))
    expect(layer).toEqual({ web: 0, api: 1, cache: 1, db: 2 })
    expect(g.nodes.find((n) => n.label === 'web')?.x).toBeLessThan(g.nodes.find((n) => n.label === 'db')?.x ?? 0)
    expect(g.edges).toHaveLength(3)
    expect(g.left).toBe(0)
  })

  it('ends on a cycle and never goes past the layers it has room for', () => {
    const cyc = layoutOf(answer([edge('a', 'b'), edge('b', 'c'), edge('c', 'a')]), { errorsOnly: false })
    expect(cyc.nodes).toHaveLength(3)
    const chain = Array.from({ length: 12 }, (_, i) => edge(`s${i}`, `s${i + 1}`))
    expect(Math.max(...layoutOf(answer(chain), { errorsOnly: false }).nodes.map((n) => n.layer))).toBe(MAX_LAYERS - 1)
  })

  it('draws at most the server\'s hundred calls, and keeps only the failed ones when asked', () => {
    const many = Array.from({ length: 130 }, (_, i) => edge(`a${i}`, `b${i}`))
    const g = layoutOf(answer(many, { edges_total: 130, truncated: true }), { errorsOnly: false })
    expect(g.edges).toHaveLength(100)
    expect(g.left).toBe(30)
    const mixed = answer([edge('a', 'b'), edge('b', 'c', { errors: 5, error_ratio: 0.05 }), edge('c', 'd', { errors: 1, error_ratio: 0.01 })])
    expect(layoutOf(mixed, { errorsOnly: true }).edges.map((e) => [e.from, e.token])).toEqual([['ns/Deployment/b', 'state-crit'], ['ns/Deployment/c', 'state-warn']])
  })

  it('colours a call by its failures and also dashes it, and names an end that is no workload', () => {
    expect(edgeLook(edge('a', 'b'))).toMatchObject({ token: 'neutral', failing: false })
    expect(edgeLook(edge('a', 'b', { error_ratio: 0.2, errors: 20 }))).toMatchObject({ token: 'state-crit', failing: true })
    expect(edgeLook(edge('a', 'b', { requests: 1_000_000 })).width).toBeGreaterThan(edgeLook(edge('a', 'b', { requests: 1 })).width)
    expect(endId({ outside: 'rds' })).toBe('outside:rds')
    expect(endId({ service: 'payments' })).toBe('service:payments')
    expect(endId({ namespace: 'n', kind: 'StatefulSet', name: 'db' })).toBe('n/StatefulSet/db')
  })

  it('marks a failing workload in its box, in words and in the border, and a call back loops under', () => {
    const calls = answer([edge('web', 'api', { errors: 9, error_ratio: 0.3 }), edge('api', 'web')], { suspects: [{ id: 'ns/Deployment/api', health: 'error', signals: ['calls_fail'] }] })
    const g = layoutOf(calls, { errorsOnly: false })
    const html = draw(createElement(GraphDrawing, { layout: g, calls }))
    expect(attr(html, 'data-health').sort()).toEqual(['error', 'ok'])
    expect(html).toContain('! api')
    expect(html).toContain('stroke="var(--color-state-crit)"')
    expect(html).toContain('stroke-dasharray="5 3"')
    expect(attr(html, 'data-token')).toEqual(['state-crit', 'neutral'])
    const [a, b] = [g.nodes[0], g.nodes[1]]
    expect(edgePath(a, a)).toMatch(/^M.* C/)
    expect(edgePath(b, a)).not.toBe(edgePath(a, b))
  })

  it('gives a screen reader every call as a line, and says what a source could not read', () => {
    const calls = answer([edge('web', 'api', { errors: 3, error_ratio: 0.03, p90_ms: 123.4 })], { sources: [{ source: 'network', read: false, reason: 'permission' }, { source: 'traces', read: true }], edges_total: 4, truncated: true })
    const html = draw(createElement(GraphDrawing, { layout: layoutOf(calls, { errorsOnly: false }), calls }))
    expect(html).toContain('web calls api, 100 requests, 3% failed, p90 123 ms')
    expect(html).toContain('aria-label="Service map: 2 services, 1 calls"')
    expect(html).toContain('1 of 4 calls shown')
    expect(attr(html, 'data-testid')).toContain('nodegraph-source-note')
    expect(html).toContain('network: not read, a permission is missing')
  })
})

describe('the datagrid', () => {
  const frame = (name: string, refId: string, times: number[], values: (number | null)[]): Frame => ({ refId, name, labels: {}, times, values })
  const panel: Panel = { kind: 'datagrid', title: 'Grid', fieldDefaults: { unit: 'bytes', noValue: 'n/a' } }
  const props = (frames: Frame[]): PanelProps => ({ panel, title: 'Grid', result: { frames, moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 1 })

  it('names columns as a spreadsheet does', () => {
    expect([0, 1, 25, 26, 27, 51, 52, 701, 702].map(columnLetter)).toEqual(['A', 'B', 'Z', 'AA', 'AB', 'AZ', 'BA', 'ZZ', 'AAA'])
  })

  it('puts the series on one time axis, a cell as read in the unit and a gap as the no-value text', () => {
    const g = gridOf(panel, [frame('a', 'A', [10, 20], [1024, 2048]), frame('b', 'B', [20, 30], [5, null])])
    expect(g.columns.map((c) => [c.letter, c.name])).toEqual([['A', 'a'], ['B', 'b']])
    expect(g.rows).toEqual([
      { at: 10, cells: ['1 KiB', 'n/a'], raw: [1024, null] },
      { at: 20, cells: ['2 KiB', '5 B'], raw: [2048, 5] },
      { at: 30, cells: ['n/a', 'n/a'], raw: [null, null] },
    ])
  })

  it('draws the newest 200 rows and the first 50 columns and counts the rest', () => {
    const times = Array.from({ length: 250 }, (_, i) => i)
    const frames = Array.from({ length: 60 }, (_, i) => frame(`s${i}`, `R${i}`, times, times.map(() => 1)))
    const g = gridOf(panel, frames)
    expect([g.rows.length, g.rows[0].at, g.rowsLeft, g.columns.length, g.columnsLeft]).toEqual([GRID_ROWS_MAX, 50, 50, GRID_COLUMNS_MAX, 10])
    const html = draw(createElement(DatagridPanel, props(frames)))
    expect(html).toContain('50 older rows and 10 more series are not drawn.')
    expect(html.split('data-testid="datagrid-row"').length - 1).toBe(200)
  })

  it('is a read-only grid with its own region, row numbers and column letters', () => {
    const html = draw(createElement(DatagridPanel, props([frame('a', 'A', [10, 20], [1, 2])])))
    expect(html).toContain('role="grid" aria-readonly="true"')
    expect(html).toContain('role="region" aria-label="Grid"')
    expect(html).toMatch(/scope="row"[^>]*>1<\/th>/)
    expect(html).not.toContain('<input')
    expect(html).not.toContain('contenteditable')
  })
})

describe('the annotations list says where it reads from', () => {
  it('names the cluster timeline as its source and, for a range long past, says the newest were read', () => {
    const rows = annoRows({ events: [], rollout_history: [], summary: { total_events: 0, normal_count: 0, warning_count: 0, time_range: { start: '', end: '' } } }, annoListOptions({ kind: 'annolist' }), 0, 1)
    expect(rows).toEqual([])
    const plain = draw(createElement(AnnoRows, { rows: [] }))
    expect(plain).toContain('data-testid="annolist-source"')
    expect(plain).toContain('the cluster&#x27;s events and rollouts')
    expect(plain).not.toContain('annolist-cut')
    expect(draw(createElement(AnnoRows, { rows: [], cut: { shown: 500, total: 1200 } }))).toContain('Newest 500 of 1200 events since the range began')
  })
})

describe('the list panels share a read and follow the dashboard', () => {
  const withClient = (client: QueryClient, el: ReactElement) => draw(createElement(QueryClientProvider, { client }, el))
  const base = { title: 't', result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, fromMs: 0, toMs: 1, cluster: 'c', active: true }
  const reads = (client: QueryClient, name: string) => client.getQueryCache().findAll({ queryKey: ['dashboards', name] })

  it('reads once for panels with the same options and once more for other options', () => {
    const client = new QueryClient()
    const same = { ...base, panel: { kind: 'annolist', options: { limit: 5 } } as Panel }
    withClient(client, createElement(AnnoListPanel, same))
    withClient(client, createElement(AnnoListPanel, { ...same, title: 'another title' }))
    expect(reads(client, 'annolist')).toHaveLength(1)
    withClient(client, createElement(AnnoListPanel, { ...same, panel: { kind: 'annolist', options: { limit: 6 } } as Panel }))
    expect(reads(client, 'annolist')).toHaveLength(2)
    const dash = { ...base, panel: { kind: 'dashlist', options: { maxItems: 4 } } as Panel }
    withClient(client, createElement(DashListPanel, dash))
    withClient(client, createElement(DashListPanel, dash))
    expect(reads(client, 'dashlist')).toHaveLength(1)
  })

  it('asks the dashboard list for one more than it shows, and the issue check as the shared read', async () => {
    const qc = new QueryClient()
    withClient(qc, createElement(DashListPanel, { ...base, panel: { kind: 'dashlist', options: { maxItems: 4 } } as Panel }))
    expect(reads(qc, 'dashlist')[0].queryKey[2]).toMatchObject({ limit: 5 })
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: { window_minutes: 60, generated_at: '', issues: [] } })
    await readIssues('c', 'web')
    expect(get.mock.calls[0]).toMatchObject(['/cluster/issues', { params: { cluster: 'c', namespace: 'web', shared: true } }])
    get.mockRestore()
  })

  it('has no timer of its own while the dashboard\'s refresh is off or paused, and the list\'s own period while it runs', () => {
    const every = (live: boolean | undefined) => {
      const client = new QueryClient()
      withClient(client, createElement(DashListPanel, { ...base, panel: { kind: 'dashlist' } as Panel, live }))
      const q = reads(client, 'dashlist')[0]
      const own = (o: unknown) => (o as { refetchInterval?: unknown } | undefined)?.refetchInterval
      const interval = own(q.observers[0]?.options) ?? own(q.options)
      return typeof interval === 'function' ? (interval as (x: unknown) => unknown)(q) : interval
    }
    expect(every(false)).toBe(false)
    expect(every(true)).toBe(60_000)
  })
})

describe('the node graph with the call graph off', () => {
  afterEach(() => vi.useRealTimers())
  const now = Date.parse('2026-12-09T12:00:30Z')
  const from = now - 3_600_000
  const key = (win: { start: string; end: string }) => ['dashboards', 'nodegraph', 'c', 'web', win.start, win.end]

  it('says why instead of drawing, and tells the AI the reason and no number', () => {
    vi.useFakeTimers({ now })
    const client = new QueryClient()
    client.setQueryData(key(graphWindow(from, now, now)), null)
    const html = draw(createElement(QueryClientProvider, { client }, createElement(NodeGraphPanel, { panel: { kind: 'nodeGraph', options: { namespace: 'web' } } as Panel, title: 't', result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, fromMs: from, toMs: now, cluster: 'c', active: true })))
    expect(html).toContain('data-testid="nodegraph-unavailable"')
    expect(html).not.toContain('nodegraph-panel')
    expect(graphShown({ askable: true, namespace: 'web', calls: { available: false, reason: 'off', sources: [], paths: [], suspects: [], edges: [], edges_total: 0 }, layout: undefined, active: true, loading: false, error: null })).toEqual({ state: 'no_data', graph_off: 'off' })
    expect(graphShown({ askable: false, namespace: '', calls: undefined, layout: undefined, active: true, loading: false, error: null })).toEqual({ state: 'no_data', reason: 'no_namespace' })
  })

  it('says "no calls" only when every source was read, and else names the ones that were not', () => {
    vi.useFakeTimers({ now })
    const answer = (...sources: CallsAnswer['sources']): CallsAnswer => ({ available: true, sources, paths: [], suspects: [], edges: [], edges_total: 0 })
    const drawn = (calls: CallsAnswer) => {
      const client = new QueryClient()
      client.setQueryData(key(graphWindow(from, now, now)), calls)
      return draw(createElement(QueryClientProvider, { client }, createElement(NodeGraphPanel, { panel: { kind: 'nodeGraph', options: { namespace: 'web' } } as Panel, title: 't', result: { frames: [], moreSeries: 0, logs: [], logsTruncated: false }, fromMs: from, toMs: now, cluster: 'c', active: true })))
    }
    const tellOf = (calls: CallsAnswer) => graphShown({ askable: true, namespace: 'web', calls, layout: layoutOf(calls, { errorsOnly: false }), active: true, loading: false, error: null })
    const read = answer({ source: 'traces', read: true }, { source: 'network', read: true })
    expect(drawn(read)).toContain('No calls between services in this window.')
    expect(drawn(read)).not.toContain('nodegraph-source-note')
    expect(tellOf(read)).toEqual({ state: 'no_data', items: 0, edges: 0 })
    const half = answer({ source: 'traces', read: true }, { source: 'network', read: false, reason: 'no_metrics' })
    expect(drawn(half)).toContain('No calls between services in what was read.')
    expect(drawn(half).match(/nodegraph-source-note/g)).toHaveLength(1)
    expect(tellOf(half)).toMatchObject({ graph_unread: ['network: no_metrics'] })
    const none = answer({ source: 'traces', read: false, reason: 'no_prometheus' }, { source: 'network', read: false, reason: 'no_prometheus' })
    expect(drawn(none)).toContain('The calls between services were not read')
    expect(drawn(none)).toContain('traces: the cluster has no Prometheus.')
    expect(tellOf(none)).toMatchObject({ graph_unread: ['traces: no_prometheus', 'network: no_prometheus'] })
  })
})

describe('the datagrid selects a series and sorts what it draws', () => {
  const frame = (name: string, refId: string, times: number[], values: (number | null)[]): Frame => ({ refId, name, labels: {}, times, values })
  const frames = [frame('a', 'A', [10, 20, 30], [3, 1, 2]), frame('b', 'B', [10, 20, 30], [null, 9, 8])]

  it('shows only the selected series when the options name one (Grafana\'s selectedSeries)', () => {
    expect(gridOf({ kind: 'datagrid' }, frames).columns.map((c) => c.name)).toEqual(['a', 'b'])
    expect(gridOf({ kind: 'datagrid', options: { selectedSeries: 1 } }, frames).columns.map((c) => c.name)).toEqual(['b'])
    expect(gridOf({ kind: 'datagrid', options: { selectedSeries: 0 } }, frames).columnsLeft).toBe(0)
    expect(gridOf({ kind: 'datagrid', options: { selectedSeries: 'x' } }, frames).columns).toHaveLength(2)
  })

  it('orders the rows by a column either way with blanks last, and by time, leaving the rows as they were', () => {
    const rows = gridOf({ kind: 'datagrid' }, frames).rows
    expect(sortedRows(rows, { column: 0, desc: false }).map((r) => r.at)).toEqual([20, 30, 10])
    expect(sortedRows(rows, { column: 0, desc: true }).map((r) => r.at)).toEqual([10, 30, 20])
    expect(sortedRows(rows, { column: 1, desc: false }).map((r) => r.at)).toEqual([30, 20, 10])
    expect(sortedRows(rows, { column: 1, desc: true }).map((r) => r.at)).toEqual([20, 30, 10])
    expect(sortedRows(rows, { column: -1, desc: true }).map((r) => r.at)).toEqual([30, 20, 10])
    expect(sortedRows(rows, null)).toBe(rows)
    expect(rows.map((r) => r.at)).toEqual([10, 20, 30])
  })
})
