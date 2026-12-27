import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn(), labels: vi.fn(), metrics: vi.fn(), logql: vi.fn() }))
vi.mock('./api', () => ({ queryApi: api, QUERY_BASE: '/obs', dashboardsApi: {} }))

import { dataOf, extendProbes, hasData, planProbes, probeOf, PROBE_MAX, ROW_PROBE_PANELS } from './dataProbe'
import { CONCURRENT_QUERIES, dashboardQueries, panelRequests, runRequest, type PanelContext } from './queries'
import { expandRepeats } from './structure'
import { showVerdict } from './structure'
import type { LayoutItem, Panel } from './model'

const TO = Date.UTC(2026, 11, 9, 6, 0, 0)
const ctx = (over: Partial<PanelContext> = {}): PanelContext => ({
  cluster: 'kind-a', fromMs: TO - 3_600_000, toMs: TO, widthPx: 800, utcOffsetSec: 0,
  scope: { variables: [{ name: 'ns', kind: 'query', value: ['web'], text: ['web'], options: ['web'] }], fromMs: TO - 3_600_000, toMs: TO },
  ...over,
})
const panel = (expr: string, over: Partial<Panel> = {}): Panel => ({ kind: 'timeseries', title: 'p', queries: [{ refId: 'A', expr }], ...over })

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset()
})

describe('the instant read of a data condition', () => {
  it("is the panel's first number query as one instant read at the end of the range", () => {
    const r = probeOf(panel('rate(up{namespace="$ns"}[5m])'), ctx())
    expect(r).toMatchObject({ kind: 'prometheus', instant: true, expr: 'rate(up{namespace="web"}[5m])' })
    expect(r && r.start === r.end).toBe(true)
    // a probe made for a dashboard's view says where it reads for
    expect(probeOf(panel('up'), ctx({ screen: 'dashboard' }))).toMatchObject({ origin: 'dashboard/timeseries' })
    // a panel with only a hidden or blank query, or a log query, has nothing to read: its rule stays unknown
    expect(probeOf(panel(' '), ctx())).toBeNull()
    expect(probeOf({ kind: 'logs', queries: [{ refId: 'A', store: 'loki', expr: '{a="b"}' }] }, ctx())).toBeNull()
  })

  it('reads no LogQL metric of a log store the cluster lacks, and reads it where the store is', () => {
    const logMetric = { kind: 'timeseries', queries: [{ refId: 'A', store: 'loki', expr: 'sum(count_over_time({app="x"}[1m]))' }] } as Panel
    expect(probeOf(logMetric, ctx({ storesOff: { logs: true } }))).toBeNull()
    expect(probeOf(logMetric, ctx({ storesOff: { logs: false } }))).toMatchObject({ kind: 'logMetric', instant: true })
  })

  it('judges data from the values the read brings, and keeps a rule unknown until then', () => {
    const rule = { conditions: [{ kind: 'data', hasData: true }] }
    const input = { variables: [], rangeMs: 3_600_000 }
    expect(showVerdict(rule, input, dataOf(['k'], {}))).toBe('unknown')
    expect(hasData({ frames: [{ refId: 'A', name: '', labels: {}, times: [1], values: [null] }], moreSeries: 0 })).toBe(false)
    expect(hasData({ frames: [{ refId: 'A', name: '', labels: {}, times: [1], values: [3] }], moreSeries: 0 })).toBe(true)
    expect(hasData({ frames: [], moreSeries: 0, unavailable: true })).toBeUndefined()
    expect(showVerdict(rule, input, dataOf(['k'], { k: false }))).toBe('hide')
    expect(showVerdict(rule, input, dataOf(['k'], { k: true }))).toBe('show')
    // a row asks its first panels: one with data is enough, all read and none is none
    expect(dataOf(['a', 'b'], { a: false, b: true })).toBe(true)
    expect(dataOf(['a', 'b'], { a: false })).toBeUndefined()
    expect(dataOf([], {})).toBeUndefined()
  })

  it('reads each distinct request once, a row only its first panels, and no more than the cap', () => {
    const targets = [
      { id: 'panel:a', panels: [panel('up')] },
      { id: 'panel:b', panels: [panel('up')] },
      { id: 'row:0', panels: [panel('a1'), panel('a2'), panel('a3'), panel('a4'), panel('a5')] },
    ]
    const plan = planProbes(targets, ctx())
    // up is asked once for both panels; the row asks three of its five
    expect(plan.requests.size).toBe(1 + ROW_PROBE_PANELS)
    expect(plan.byId['row:0']).toHaveLength(ROW_PROBE_PANELS)
    const many = planProbes(Array.from({ length: PROBE_MAX + 5 }, (_, i) => ({ id: `panel:${i}`, panels: [panel(`m_${i}`)] })), ctx())
    expect([many.requests.size, many.left]).toEqual([PROBE_MAX, 5])
    // a target past the cap is left unread, so its rule is unknown and the panel shows
    expect(dataOf(many.byId['panel:14'], {})).toBeUndefined()
  })

  it('gives a row a read that is made anyway, the limit being reached', () => {
    const long = Array.from({ length: 20 }, (_, i) => panel(`a_${i}`))
    const plan = planProbes([{ id: 'row:0', panels: long }, { id: 'row:1', panels: [panel('b0'), panel('b1'), panel('b2'), panel('a_0')] }], ctx())
    const none = Object.fromEntries([...plan.requests.keys()].map((k) => [k, false]))
    const whole = extendProbes(plan, none)
    expect(whole.requests.size).toBe(PROBE_MAX)
    expect([whole.byId['row:1'].length, whole.partial.has('row:1'), whole.left]).toEqual([4, false, 1])
  })
})

describe('the probes of panels the ad hoc filters leave out', () => {
  it('reads a left-out panel without the filters, so the probe costs what its read costs', () => {
    const filters = [{ key: 'pod', operator: '=', value: 'a' }]
    const plain = panel('up')
    const left = panel('up', { ext: { 'adhoc.exclude': true } })
    const viewer = panel('up')
    const keys = (p: Panel, off = false) => [...planProbes([{ id: 'panel:x', panels: [p] }], ctx({ adhoc: filters }), PROBE_MAX, () => off).requests.values()].map((r) => (r as { expr: string }).expr)
    expect(keys(plain)).toEqual(['up{pod="a"}'])
    expect(keys(left)).toEqual(['up'])
    expect(keys(viewer, true)).toEqual(['up'])
    // the left-out panel and the plain one are two reads when filters are on, one when they are not
    const two = planProbes([{ id: 'panel:a', panels: [plain] }, { id: 'panel:b', panels: [left] }], ctx({ adhoc: filters }))
    expect(two.requests.size).toBe(2)
  })
})

describe('a repeated panel under the six-at-once limit', () => {
  it('reads the copies of a repeat, and the data probes with them, six at a time', async () => {
    // a panel repeated over 12 values, two queries each, plus six probes: every read goes through dashboardQueries
    let running = 0
    let most = 0
    api.range.mockImplementation(async () => {
      running++
      most = Math.max(most, running)
      await new Promise((r) => setTimeout(r, 2))
      running--
      return { available: true, results: [] }
    })
    api.instant.mockImplementation(async () => {
      running++
      most = Math.max(most, running)
      await new Promise((r) => setTimeout(r, 2))
      running--
      return { available: true, results: [] }
    })
    const repeated: Panel = { kind: 'timeseries', title: '$pod', queries: [{ refId: 'A', expr: 'up{pod="$pod"}' }, { refId: 'B', expr: 'down{pod="$pod"}' }], repeat: { variable: 'pod' } }
    const items: LayoutItem[] = [{ panel: 'p', x: 0, y: 0, w: 24, h: 6 }]
    const values = Array.from({ length: 20 }, (_, i) => `pod-${i}`)
    const { cells, more } = expandRepeats(items, { p: repeated }, () => values)
    expect([cells.length, more.p]).toEqual([12, 8])
    const requests = cells.flatMap((c) => panelRequests(repeated, ctx({ scope: { variables: [{ name: 'pod', kind: 'query', value: [c.repeat?.value ?? ''], text: [], options: values }], fromMs: TO - 3_600_000, toMs: TO } })))
    const probes = [...planProbes(cells.slice(0, 6).map((c) => ({ id: c.key, panels: [{ ...repeated, queries: [{ refId: 'A', expr: `p_${c.key}` }] }] })), ctx()).requests.values()]
    const all = [...requests, ...probes]
    // 12 copies x 2 queries + 6 probes, and none read beyond the dashboard's limit
    expect(all.length).toBe(30)
    await Promise.all(all.map((r) => runRequest(r)))
    expect(most).toBeGreaterThan(1)
    expect(most).toBeLessThanOrEqual(CONCURRENT_QUERIES)
    expect(api.range.mock.calls.length + api.instant.mock.calls.length).toBe(30)
    expect(dashboardQueries.running).toBe(0)
  })
})
