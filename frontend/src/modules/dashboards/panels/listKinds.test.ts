import { describe, expect, it } from 'vitest'

import { DRAWN_KINDS, isDrawn, type Panel } from '../model'
import { PANEL_BODIES } from './bodies'
import { ALERT_LIST_EVERY_MS, alertListFilters, alertListOptions, annoHours, annoReadLimit, annoListOptions, dashListOptions, graphWindow, isSelfRead, nodeGraphOptions, readsNoQueries, withOptions, optionsFromText, GRAPH_EDGES_MAX } from './listKinds'
import { listEvery, readState } from './selfState'
import { suggestKinds, type ResultShape } from '../edit/viz/suggest'
import { NUMERIC_KINDS } from '../queries'

const panel = (kind: string, options: Record<string, unknown> = {}): Panel => ({ kind, options })

describe('the new kinds are registered where the old ones are', () => {
  it('draws the five kinds, each with a body, and none of the four self-reading ones takes a query', () => {
    for (const kind of ['datagrid', 'alertlist', 'dashlist', 'annolist', 'nodeGraph', 'issues']) {
      expect(DRAWN_KINDS).toContain(kind)
      expect(isDrawn(kind)).toBe(true)
      expect(PANEL_BODIES[kind]).toBeTypeOf('function')
    }
    expect(['alertlist', 'dashlist', 'annolist', 'nodeGraph', 'issues'].every(isSelfRead)).toBe(true)
    expect(isSelfRead('datagrid')).toBe(false)
    expect(readsNoQueries('datagrid')).toBe(false)
    expect(readsNoQueries('text') && readsNoQueries('nodeGraph')).toBe(true)
    // a datagrid is read as a table is: the same numbers from the same queries
    expect(NUMERIC_KINDS).toContain('datagrid')
  })

  it('offers the datagrid beside the table when there are many values or series', () => {
    const shape: ResultShape = { data: 'numbers', series: 20, instant: true, points: 1, min: 1, max: 9, binary: false, buckets: false, nonNegative: true, many: true }
    expect(suggestKinds(shape).map((s) => s.kind)).toEqual(['table', 'bargauge', 'datagrid', 'hostmap', 'barchart'])
    expect(suggestKinds({ ...shape, instant: false, points: 5 }).map((s) => s.kind)).toEqual(['table', 'bargauge', 'timeseries', 'datagrid', 'boxplot'])
  })
})

describe('the options', () => {
  it('reads the alert list with Grafana\'s state filter as a status and keeps the count in range', () => {
    // no filter, or normal off as Grafana\'s default has it, is what is not resolved
    expect(alertListOptions(panel('alertlist'))).toEqual({ maxItems: 10, status: '', alertName: '', severity: '' })
    expect(alertListOptions(panel('alertlist', { stateFilter: { firing: true, pending: true, recovering: true, error: true, normal: false, noData: false } })).status).toBe('')
    expect(alertListOptions(panel('alertlist', { stateFilter: { firing: true, normal: false }, maxItems: 500, alertName: ' disk ' }))).toEqual({ maxItems: 50, status: 'firing', alertName: 'disk', severity: '' })
    // normal alone is the resolved ones, normal with another state is all of them
    expect(alertListOptions(panel('alertlist', { stateFilter: { normal: true } })).status).toBe('resolved')
    expect(alertListOptions(panel('alertlist', { stateFilter: { firing: true, normal: true } })).status).toBe('all')
    expect(alertListOptions(panel('alertlist', { status: 'stale', stateFilter: { firing: true } })).status).toBe('stale')
    expect(alertListOptions(panel('alertlist', { status: 'all' })).status).toBe('all')
    expect(alertListOptions(panel('alertlist', { maxItems: 0.5 })).maxItems).toBe(10)
  })

  it('asks the inbox for pages of the panel\'s own cluster, never the resolved ones unless asked, and nothing the options did not say', () => {
    const own = (o: Record<string, unknown>) => alertListFilters(alertListOptions(panel('alertlist', o)), 'prod')
    expect(own({ status: 'firing', maxItems: 5 })).toEqual([{ status: 'firing', limit: 5, offset: 0, cluster: 'prod' }])
    expect(own({}).map((f) => f.status)).toEqual(['firing', 'stale'])
    expect(own({ status: 'all' }).map((f) => f.status)).toEqual([undefined])
    expect(own({ status: 'resolved' }).map((f) => f.status)).toEqual(['resolved'])
    expect(own({ alertName: 'x', severity: 'critical' })).toHaveLength(2)
    expect(own({ alertName: 'x', severity: 'critical' })[0]).toMatchObject({ q: 'x', severity: 'critical' })
  })

  it('reads the dashboard list, the annotations list and the node graph', () => {
    expect(dashListOptions(panel('dashlist', { query: ' cpu ', tags: ['a', 'a', ' ', 3, 'b'], folder: 'ops', maxItems: 3 }))).toEqual({ maxItems: 3, query: 'cpu', tags: ['a', 'b'], folder: 'ops' })
    expect(annoListOptions(panel('annolist', { type: 'Bogus', limit: 7 }))).toEqual({ limit: 7, onlyInTimeRange: false, type: '', showRollouts: true })
    expect(annoListOptions(panel('annolist', { type: 'Warning', showRollouts: false, onlyInTimeRange: true }))).toMatchObject({ type: 'Warning', showRollouts: false, onlyInTimeRange: true })
    expect(nodeGraphOptions(panel('nodeGraph', { namespace: ' $ns ', errorsOnly: true }))).toEqual({ namespace: '$ns', errorsOnly: true, colourBy: 'failure', failCritPercent: 5, latencyCritMs: 1000, unit: 'workload', maxNodes: 100, expected: {} })
    expect(nodeGraphOptions(panel('nodeGraph', { colourBy: 'latency', failCritPercent: 2.5, latencyCritMs: 300, unit: 'namespace', maxNodes: 7 }))).toMatchObject({ colourBy: 'latency', failCritPercent: 2.5, latencyCritMs: 300, unit: 'namespace', maxNodes: 7 })
    // out of range or of the wrong kind falls back
    expect(nodeGraphOptions(panel('nodeGraph', { colourBy: 'x', failCritPercent: 0, latencyCritMs: -1, unit: 'cluster', maxNodes: 900 }))).toMatchObject({ colourBy: 'failure', failCritPercent: 5, latencyCritMs: 1000, unit: 'workload', maxNodes: 100 })
  })

  it('reads the timeline back a day, or from the range\'s start up to now in whole hours, never past 90 days', () => {
    const o = annoListOptions(panel('annolist'))
    const H = 3_600_000
    const now = 1_000 * H
    expect(annoHours(o, now - 5 * H, now)).toBe(24)
    expect(annoHours({ ...o, onlyInTimeRange: true }, now - 5 * H - 1, now)).toBe(6)
    expect(annoHours({ ...o, onlyInTimeRange: true }, now - 1000, now)).toBe(1)
    expect(annoHours({ ...o, onlyInTimeRange: true }, now - 400 * 24 * H, now)).toBe(90 * 24)
    // a range two hours long that ended a week ago: the read goes back to its start, which is a week and two hours
    expect(annoHours({ ...o, onlyInTimeRange: true }, now - 170 * H, now)).toBe(170)
  })

  it('asks for more events when the range ended long ago, since the newest come first', () => {
    const o = { ...annoListOptions(panel('annolist', { limit: 10 })), onlyInTimeRange: true }
    const H = 3_600_000
    expect(annoReadLimit(o, 100 * H - 1000, 100 * H)).toBe(10)
    expect(annoReadLimit(o, 90 * H, 100 * H)).toBe(500)
    expect(annoReadLimit({ ...o, onlyInTimeRange: false }, 1, 100 * H)).toBe(10)
  })

  it('refreshes a list panel on its own timer only while the dashboard\'s refresh runs', () => {
    expect(ALERT_LIST_EVERY_MS).toBe(30_000)
    expect(listEvery(ALERT_LIST_EVERY_MS, false)).toBe(false)
    const every = listEvery(ALERT_LIST_EVERY_MS, true)
    expect(typeof every === 'function' && every({ state: { error: null } })).toBe(30_000)
    expect(typeof every === 'function' && every({ state: { error: Object.assign(new Error('no'), { response: { status: 403 } }) } })).toBe(false)
    expect(typeof listEvery(ALERT_LIST_EVERY_MS, undefined)).toBe('function')
  })

  it('works out the call graph window: whole minutes, its end not past now, 1 minute to 24 hours', () => {
    const now = Date.UTC(2026, 11, 9, 10, 30, 45)
    expect(graphWindow(now - 3_600_000, now + 99_000, now)).toEqual({ start: '2026-12-09T09:30:00.000Z', end: '2026-12-09T10:30:00.000Z' })
    expect(graphWindow(now - 7 * 86_400_000, now, now).start).toBe('2026-12-08T10:30:00.000Z')
    expect(graphWindow(now - 5_000, now, now)).toEqual({ start: '2026-12-09T10:29:00.000Z', end: '2026-12-09T10:30:00.000Z' })
    // two moments in one minute are the same read
    expect(graphWindow(now - 3_600_000, now, now)).toEqual(graphWindow(now - 3_600_000 + 7000, now + 9000, now + 9000))
    expect(GRAPH_EDGES_MAX).toBe(100)
  })

  it('writes options as the editor does: a blank or undefined key leaves, false stays', () => {
    expect(withOptions('', { maxItems: 20 })).toBe(JSON.stringify({ maxItems: 20 }, null, 2))
    expect(withOptions(JSON.stringify({ maxItems: 20, status: 'firing' }), { status: '' })).toBe(JSON.stringify({ maxItems: 20 }, null, 2))
    expect(withOptions(JSON.stringify({ a: 1 }), { a: undefined })).toBe('')
    expect(optionsFromText(withOptions('', { showRollouts: false }))).toEqual({ showRollouts: false })
    // text that is not JSON of an object is started over, never thrown
    expect(optionsFromText('{oops')).toEqual({})
    expect(withOptions('[1]', { a: 1 })).toBe(JSON.stringify({ a: 1 }, null, 2))
  })
})

describe('what a self-reading panel tells the frame', () => {
  const err = (status: number, headers: Record<string, string> = {}) => ({ response: { status, headers, data: { detail: `no ${status}` } } })
  it('tells a refusal, the read limit with its wait, a failure, rows and nothing read yet, never a row', () => {
    expect(readState({ active: true, loading: false, error: err(403), items: undefined })).toEqual({ state: 'refused', reason: 'no 403' })
    expect(readState({ active: true, loading: false, error: err(429, { 'retry-after': '7' }), items: undefined })).toEqual({ state: 'limited', reason: 'no 429', retry_after_s: 7 })
    expect(readState({ active: true, loading: false, error: err(500), items: undefined }).state).toBe('failed')
    // a 422 of a panel's own API is no metrics store limit: it is a failure there, as it reads on the screen
    expect(readState({ active: true, loading: false, error: err(422), items: undefined })).toEqual({ state: 'failed', reason: 'no 422' })
    expect(readState({ active: true, loading: true, error: null, items: undefined })).toEqual({ state: 'loading' })
    expect(readState({ active: false, loading: false, error: null, items: undefined })).toEqual({ state: 'not_read' })
    expect(readState({ active: true, loading: false, error: null, items: 3 })).toEqual({ state: 'shown', items: 3 })
    expect(readState({ active: true, loading: false, error: null, items: 0 })).toEqual({ state: 'no_data', items: 0 })
  })
})
