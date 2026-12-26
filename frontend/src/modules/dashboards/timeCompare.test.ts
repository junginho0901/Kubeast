import { describe, expect, it, vi } from 'vitest'

vi.mock('./api', () => ({ queryApi: {}, QUERY_BASE: '/obs', dashboardsApi: {} }))

import type { Panel } from './model'
import { panelRequests, type PanelContext } from './queries'
import type { PanelResult } from './panels/common'
import { COMPARE_MARK, compareContext, compareSpan, earlierRequests, mergeCompare, ownContext, panelTime, parseSpan, ownTimeWritten } from './timeCompare'

const H = 3_600_000
const D = 24 * H
const panel = (ext: Record<string, unknown>): Panel => ({ kind: 'timeseries', ext })
const NOW = Date.UTC(2026, 11, 9, 12, 0, 0)

describe('panel time', () => {
  it('reads Grafana spans', () => {
    expect(parseSpan('1h')).toBe(H)
    expect(parseSpan('2d')).toBe(2 * D)
    expect(parseSpan('1w')).toBe(7 * D)
    expect(parseSpan('now-1h')).toBeNull()
  })

  it('leaves a panel with no option on the dashboard range', () => {
    expect(panelTime(panel({}), NOW - H, NOW)).toEqual({ fromMs: NOW - H, toMs: NOW, shiftMs: 0 })
  })

  it('shifts the range back by timeShift', () => {
    const t = panelTime(panel({ timeShift: '1d' }), NOW - H, NOW)
    expect(t).toEqual({ fromMs: NOW - H - D, toMs: NOW - D, shiftMs: D })
  })

  it('takes relative time from the range end, a calendar start from its day', () => {
    expect(panelTime(panel({ timeFrom: '6h' }), NOW - D, NOW).fromMs).toBe(NOW - 6 * H)
    expect(panelTime(panel({ timeFrom: 'now/d' }), NOW - D, NOW, 'utc').fromMs).toBe(Date.UTC(2026, 11, 9))
  })

  it('never reads past the dashboard end: a shift forward is not taken', () => {
    const t = panelTime(panel({ timeShift: '-1h' }), NOW - 2 * H, NOW)
    expect(t).toEqual({ fromMs: NOW - 2 * H, toMs: NOW, shiftMs: 0 })
  })
})

describe('comparison with an earlier period', () => {
  it('is off unless the panel asks, previous = the range itself', () => {
    expect(compareSpan(panel({}), NOW - H, NOW)).toBe(0)
    expect(compareSpan(panel({ compare: 'previous' }), NOW - H, NOW)).toBe(H)
    expect(compareSpan(panel({ compare: '1w' }), NOW - H, NOW)).toBe(7 * D)
    expect(compareSpan(panel({ compare: 'bogus' }), NOW - H, NOW)).toBe(0)
    // the keys Grafana 13.4 writes, as the importer keeps them
    expect(compareSpan(panel({ timeCompare: '1d' }), NOW - H, NOW)).toBe(D)
    expect(compareSpan(panel({ timeCompare: '__previousPeriod' }), NOW - H, NOW)).toBe(H)
    expect(compareSpan(panel({ timeCompare: '1M' }), NOW - H, NOW)).toBe(30 * D)
  })

  it('reads the same range one span earlier, no wider', () => {
    const ctx = { fromMs: NOW - H, toMs: NOW } as PanelContext
    const c = compareContext(ctx, D)
    expect(c.toMs - c.fromMs).toBe(H)
    expect(c.toMs).toBe(NOW - D)
  })

  it('draws the earlier series over the panel\'s, named and moved forward', () => {
    const r: PanelResult = {
      frames: [
        { refId: 'A', name: 'cpu', labels: {}, times: [10, 20], values: [1, 2] },
        { refId: `A${COMPARE_MARK}`, name: 'cpu', labels: {}, times: [10 - 86_400, 20 - 86_400], values: [3, 4] },
      ],
      moreSeries: 0, logs: [], logsTruncated: false,
    }
    const out = mergeCompare(r, D, '1d earlier')
    expect(out.frames.map((f) => [f.refId, f.name])).toEqual([['A', 'cpu'], ['A', 'cpu (1d earlier)']])
    expect(out.frames[1].times).toEqual([10, 20])
  })
})

describe('the requests of a panel with a comparison', () => {
  const to = Date.UTC(2026, 11, 3, 6, 0, 0)
  const dash = { cluster: 'c', fromMs: to - H, toMs: to, range: 'now-1h|now', widthPx: 600, scope: { variables: [], fromMs: to - H, toMs: to }, utcOffsetSec: 0 }
  const queries = [{ refId: 'A', expr: 'up' }, { refId: 'B', expr: 'up', instant: true }, { refId: 'C', expr: '{app="x"}', store: 'loki' }]
  const p = (e: Record<string, unknown>): Panel => ({ kind: 'timeseries', queries, ext: e })

  it('adds one earlier set of the range queries of Prometheus only, marked, one span back', () => {
    const own = panelRequests(p({ compare: '1d' }), dash)
    const earlier = earlierRequests(p({ compare: '1d' }), dash, D, 600, {}, own)
    expect(earlier.map((r) => r.refId)).toEqual([`A${COMPARE_MARK}`])
    const a = own.find((r) => r.refId === 'A')!
    const e = earlier[0]
    if (a.kind !== 'prometheus' || e.kind !== 'prometheus') throw new Error('kind')
    expect(a.start - e.start).toBe(86_400)
    expect(a.end - e.end).toBe(86_400)
    expect(e.step).toBe(a.step)
  })

  it('says the screen it reads for, as the panel\'s own reads do, so the pool does not take it for a console read', () => {
    const named = { ...dash, screen: 'dashboard' as const }
    const own = panelRequests(p({ compare: '1d' }), named)
    const earlier = earlierRequests(p({ compare: '1d' }), named, D, 600, {}, own)
    expect(own.every((r) => r.kind === 'skipped' || r.origin === 'dashboard/timeseries')).toBe(true)
    expect(earlier.length).toBe(1)
    expect(earlier.every((r) => r.kind !== 'skipped' && r.origin === 'dashboard/timeseries')).toBe(true)
  })

  it('adds none without the key, and none while the panel sends none of its own', () => {
    const own = panelRequests(p({}), dash)
    expect(earlierRequests(p({}), dash, 0, 600, {}, own)).toEqual([])
    expect(earlierRequests(p({ compare: '1d' }), dash, D, 600, {}, [])).toEqual([])
  })

  it('a panel with a shift reads a range of its own and says so in the name the screen reads by', () => {
    const c = ownContext(p({ timeShift: '1d' }), dash)
    expect(c.toMs).toBe(to - D)
    expect(c.range).toContain('1d')
    expect(ownContext(p({}), dash)).toBe(dash)
  })
})

describe('what a panel says of its own time', () => {
  const of = (ext: Record<string, unknown>) => ownTimeWritten({ title: 'x', kind: 'stat', ext }, 100_000_000, 103_600_000)

  it('names the relative time and the shift that were applied, and nothing where the dashboard\'s range is read', () => {
    expect(of({ timeShift: '1d' })).toEqual({ from: '', shift: '1d' })
    expect(of({ timeFrom: '24h' })).toEqual({ from: '24h', shift: '' })
    expect(of({ timeFrom: '6h', timeShift: '1d' })).toEqual({ from: '6h', shift: '1d' })
    expect(of({})).toBeNull()
    // the dashboard's own hour, and a shift that is not read
    expect(of({ timeFrom: '1h' })).toBeNull()
    expect(of({ timeShift: '1d/d' })).toBeNull()
  })
})
