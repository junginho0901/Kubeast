import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeRender, fakeUnmount } from '@/testing/fakeHooks'

const post = vi.hoisted(() => vi.fn())
const aiState = vi.hoisted(() => ({ value: 'on' }))
const matrix = vi.hoisted(() => ({ value: {} as Record<string, string[]> }))
const range = vi.hoisted(() => vi.fn())

vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), ...(await import('@/testing/fakeHooks')).fakeHooks }))
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: { permissions_matrix: matrix.value } }) }))
vi.mock('@/hooks/usePrometheusQuery', () => ({ useAIState: () => aiState.value }))
vi.mock('@/services/api', () => ({ api: { me: () => undefined } }))
vi.mock('@/services/api/client', () => ({ client: { post } }))
vi.mock('../../api', () => ({ queryApi: { range }, QUERY_BASE: '/obs', dashboardsApi: {} }))

import type { Panel } from '../../model'
import type { Frame, PanelRequest } from '../../queries'
import { READ_PERMISSION } from '../useAssist'
import { drawBands } from './bands'
import {
  ANALYSIS_PERMISSION, analysable, analysisOffered, bandsOf, baselineRead, changeTime, compareBody, limitOf, rangeRequests, seriesOfFrames,
  trendsOf, useAnalysisAccess, useBaseline, useCompare, type CompareInput,
} from './useAnalysis'

// The analyses on the view: shown only with ai on, both grants and a time series panel with series; the comparison is one
// request a press, the bands one read when turned on, the trend and outlier cards no read, and no layer holds a value.

const tick = () => new Promise((r) => setTimeout(r, 0))
const req = (o: Partial<Extract<PanelRequest, { kind: 'prometheus' }>> = {}): PanelRequest => ({
  kind: 'prometheus', refId: 'A', cluster: 'c1', expr: 'sum(rate(x[1m]))', instant: false, start: 10_000, end: 13_600, step: 15, interval: '15s', ...o,
})
const frame = (name: string, values: (number | null)[], o: Partial<Frame> = {}): Frame => ({
  refId: 'A', name, labels: { pod: name }, times: values.map((_, i) => 10_000 + i * 15), values, ...o,
})
const panel: Panel = { kind: 'timeseries', title: 'CPU', queries: [{ refId: 'A', store: 'prometheus', expr: 'x' }] }

beforeEach(() => {
  fakeUnmount()
  post.mockReset()
  range.mockReset()
  aiState.value = 'on'
  matrix.value = { c1: [ANALYSIS_PERMISSION, READ_PERMISSION] }
})

describe('when the panel menu offers the analyses', () => {
  it('offers them with ai on and both grants held on the dashboard cluster', () => {
    expect(fakeRender(() => useAnalysisAccess('c1'))).toBe(true)
  })

  it('offers nothing with ai off, without the analysis grant, without the read, or with grants on another cluster only', () => {
    aiState.value = 'off'
    expect(fakeRender(() => useAnalysisAccess('c1'))).toBe(false)
    aiState.value = 'on'
    matrix.value = { c1: [READ_PERMISSION] }
    expect(fakeRender(() => useAnalysisAccess('c1'))).toBe(false)
    matrix.value = { c1: [ANALYSIS_PERMISSION] }
    expect(fakeRender(() => useAnalysisAccess('c1'))).toBe(false)
    matrix.value = { c2: [ANALYSIS_PERMISSION, READ_PERMISSION] }
    expect(fakeRender(() => useAnalysisAccess('c1'))).toBe(false)
    expect(fakeRender(() => useAnalysisAccess(''))).toBe(false)
  })

  it('puts them in a time series panel on the view only, not edited and not the large copy', () => {
    const base = { allowed: true, large: false, editing: false, kind: 'timeseries' }
    expect(analysisOffered(base)).toBe(true)
    expect(analysisOffered({ ...base, allowed: false })).toBe(false)
    expect(analysisOffered({ ...base, large: true })).toBe(false)
    expect(analysisOffered({ ...base, editing: true })).toBe(false)
    expect(analysisOffered({ ...base, kind: 'stat' })).toBe(false)
    expect(analysisOffered({ ...base, kind: undefined })).toBe(false)
  })

  it('needs a range query of Prometheus and series the panel holds', () => {
    const held = seriesOfFrames([frame('a', [1, 2, 3])])
    expect(analysable(panel, [req()], held)).toBe(true)
    expect(analysable(panel, [req({ instant: true })], held)).toBe(false)
    expect(analysable(panel, [req({ expr: ' ' })], held)).toBe(false)
    expect(analysable(panel, [], held)).toBe(false)
    expect(analysable(panel, [req()], [])).toBe(false)
    expect(analysable({ ...panel, kind: 'stat' }, [req()], held)).toBe(false)
  })

  it('takes lines over time, not a value, a text, a histogram or the comparison series', () => {
    const got = seriesOfFrames([
      frame('line', [1, 2, 3]),
      frame('one', [5], { times: [10_000] }),
      frame('num', [1, 2], { number: true }),
      frame('txt', [null, null], { text: 'x' }),
      frame('earlier', [1, 2, 3], { group: 'earlier' }),
    ])
    expect(got.map((s) => s.name)).toEqual(['line'])
    expect(got[0].key).toBe('pod=line')
  })
})

describe('the range comparison', () => {
  const input: CompareInput = { cluster: 'c1', dashboardId: 'd1', requests: [req(), req({ refId: 'B', instant: true }), req({ refId: 'C', expr: 'up' })] }

  it('sends the range queries and the panel range, with no value and no cluster in the body', () => {
    const body = compareBody(input)
    expect(body.queries).toEqual([{ ref_id: 'A', store: 'prometheus', expr: 'sum(rate(x[1m]))' }, { ref_id: 'C', store: 'prometheus', expr: 'up' }])
    expect(body.window).toEqual({ start: 10_000, end: 13_600, step: 15 })
    expect(JSON.stringify(body)).not.toMatch(/"cluster"|"values"|"points"/)
  })

  it('names each query as the panel does, a long name whole', () => {
    const refs = ['a name of the panel 1', 'a name of the panel 2']
    expect(compareBody({ ...input, requests: refs.map((refId) => req({ refId })) }).queries.map((q) => q.ref_id)).toEqual(refs)
  })

  it('names the store a query reads (source) so the server reads the one the panel draws, and nothing when it is the default', () => {
    const body = compareBody({ ...input, requests: [req({ source: 'second' }), req({ refId: 'C', expr: 'up' })] })
    expect(body.queries).toEqual([
      { ref_id: 'A', store: 'prometheus', expr: 'sum(rate(x[1m]))', source: 'second' },
      { ref_id: 'C', store: 'prometheus', expr: 'up' },
    ])
    expect(baselineRead([req({ source: 'second' })])?.source).toBe('second')
    expect(baselineRead([req()])?.source).toBeUndefined()
  })

  it('asks nothing until it is run, then once however often it is run, with the cluster in the header', async () => {
    post.mockResolvedValue({ data: { reads: 4, window: [1, 2, 3], previous: [0, 1, 12], queries: [], notes: [] } })
    fakeRender(() => useCompare(input))
    await tick()
    expect(post).not.toHaveBeenCalled()
    const first = fakeRender(() => useCompare(input))
    await first.run()
    await first.run()
    expect(post).toHaveBeenCalledTimes(1)
    const [path, , config] = post.mock.calls[0]
    expect(path).toBe('/ai/screen-analysis')
    expect(config.headers).toEqual({ 'X-Cluster-Name': 'c1' })
    expect(fakeRender(() => useCompare(input)).answer?.reads).toBe(4)
  })

  it('says why when the request is refused', async () => {
    post.mockRejectedValue({ response: { data: { detail: 'permission required: ai.tool.dashboards_analysis' } } })
    await fakeRender(() => useCompare(input)).run()
    expect(fakeRender(() => useCompare(input)).failure).toBe('permission required: ai.tool.dashboards_analysis')
  })

  it('places the change point in time by the range step', () => {
    expect(changeTime([1000, 2000, 15], 4)).toBe(1060)
  })
})

describe('the anomaly bands', () => {
  const flat = Array.from({ length: 20 }, (_, i) => 10 + (i % 2))
  const base = seriesOfFrames([frame('a', flat)])

  it('reads the range before the panel own, as long as it, one read, from the first range query', () => {
    const r = baselineRead([req({ refId: 'B', instant: true }), req(), req({ refId: 'C', expr: 'up' })])
    expect(r).toEqual({ cluster: 'c1', expr: 'sum(rate(x[1m]))', start: 10_000 - 3600, end: 10_000, step: 15 })
    expect(baselineRead([req({ instant: true })])).toBeNull()
    expect(baselineRead([])).toBeNull()
  })

  it('marks the stretch that stands away from its own earlier range, by labels, as names and times only', () => {
    const now = seriesOfFrames([frame('a', [...flat.slice(0, 6), 90, 91, ...flat.slice(8, 12)])])
    const bands = bandsOf(now, base)
    expect(bands).toEqual([{ kind: 'anomaly', series: 'a', from: now[0].times[6], to: now[0].times[7] }])
    expect(Object.keys(bands[0]).sort()).toEqual(['from', 'kind', 'series', 'to'])
  })

  it('matches each series to its own earlier range by labels even when a legend renamed it', () => {
    const jump = [...flat.slice(0, 6), 90, 91, ...flat.slice(8, 12)]
    const now = seriesOfFrames([frame('Web', jump, { labels: { pod: 'a' } }), frame('Db', flat, { labels: { pod: 'b' } })])
    const earlier = seriesOfFrames([frame('x', flat, { labels: { pod: 'b' } }), frame('y', flat, { labels: { pod: 'a' } })])
    expect(bandsOf(now, earlier).map((b) => b.series)).toEqual(['Web'])
  })

  it('marks nothing before the earlier range is read, for a series with none, or for a steady one', () => {
    const now = seriesOfFrames([frame('a', [10, 90, 10, 11, 10, 11, 10, 11])])
    expect(bandsOf(now, null)).toEqual([])
    expect(bandsOf(seriesOfFrames([frame('a', [10, 90, 10, 11, 10, 11, 10, 11]), frame('z', [10, 90])]), seriesOfFrames([frame('q', flat), frame('r', flat)]))).toEqual([])
    expect(bandsOf(seriesOfFrames([frame('a', flat)]), base)).toEqual([])
  })

  it('reads once when turned on, nothing while off, and not again on another render', async () => {
    range.mockResolvedValue({ available: true, results: [{ metric: { pod: 'a' }, points: flat.map((v, i) => ({ t: 9000 + i, v })) }] })
    const requests = [req()]
    expect(fakeRender(() => useBaseline(false, requests))).toBeNull()
    await tick()
    expect(range).not.toHaveBeenCalled()
    expect(fakeRender(() => useBaseline(true, requests))).toBeNull()
    await tick()
    const got = fakeRender(() => useBaseline(true, [req()]))
    await tick()
    expect(range).toHaveBeenCalledTimes(1)
    expect(range.mock.calls[0].slice(0, 5)).toEqual(['c1', 'sum(rate(x[1m]))', 10_000 - 3600, 10_000, 15])
    expect(range.mock.calls[0][6]).toBe('dashboard/timeseries')
    expect(got === null || got.length === 1).toBe(true)
    expect(fakeRender(() => useBaseline(true, requests))?.[0].key).toBe('pod=a')
  })

  it('does not read again on refresh ticks, and reads once more for another query, length or a range moved over half its length', async () => {
    range.mockResolvedValue({ available: true, results: [] })
    const at = (t: number, o: Partial<Extract<PanelRequest, { kind: 'prometheus' }>> = {}) => [req({ start: t, end: t + 3600, ...o })]
    fakeRender(() => useBaseline(true, at(10_000)))
    await tick()
    expect(range).toHaveBeenCalledTimes(1)
    for (const t of [10_030, 10_060, 10_090]) {
      fakeRender(() => useBaseline(true, at(t)))
      await tick()
    }
    expect(range).toHaveBeenCalledTimes(1)
    fakeRender(() => useBaseline(true, at(10_000, { step: 30 })))
    await tick()
    expect(range).toHaveBeenCalledTimes(2)
    fakeRender(() => useBaseline(true, at(10_000 + 1900, { step: 30 })))
    await tick()
    expect(range).toHaveBeenCalledTimes(3)
    fakeRender(() => useBaseline(true, at(10_000 + 1900, { step: 30, expr: 'up' })))
    await tick()
    expect(range).toHaveBeenCalledTimes(4)
  })

  it('draws a column a band and none when there are none', () => {
    const fillRect = vi.fn()
    const ctx = { save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(), fillRect } as unknown as CanvasRenderingContext2D
    const u = { ctx, bbox: { left: 0, top: 0, width: 100, height: 50 }, valToPos: (v: number) => v - 10_000 }
    expect(drawBands(u, [], '#fff', 1)).toBe(0)
    expect(fillRect).not.toHaveBeenCalled()
    expect(drawBands(u, [{ kind: 'anomaly', series: 'a', from: 10_010, to: 10_020 }], '#fff', 1)).toBe(1)
    expect(fillRect).toHaveBeenCalledTimes(1)
  })
})

describe('the trend and outlier series', () => {
  it('reads nothing: they work on the series held', () => {
    const rising = seriesOfFrames([frame('a', Array.from({ length: 12 }, (_, i) => i * 10))])
    const out = trendsOf(rising, 500)
    expect(range).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
    expect(out.trends[0].crossesAt).not.toBeNull()
    expect(trendsOf(rising).trends[0].crossesAt).toBeNull()
  })

  it('names the series that sits away from its group', () => {
    const group = seriesOfFrames([1, 2, 3, 4, 5].map((n) => frame(`p${n}`, [10 + n, 10 + n, 11 + n, 10 + n, 10 + n, 11 + n]))
      .concat(frame('odd', [500, 500, 501, 500, 500, 501])))
    expect(trendsOf(group).outliers.map((o) => o.series)).toEqual(['odd'])
  })

  it('takes the highest absolute threshold step as the limit', () => {
    expect(limitOf({ ...panel, fieldDefaults: { thresholds: { mode: 'absolute', steps: [{ value: null, color: 'green' }, { value: 70, color: 'orange' }, { value: 90, color: 'red' }] } } })).toBe(90)
    expect(limitOf({ ...panel, fieldDefaults: { thresholds: { mode: 'percentage', steps: [{ value: 80, color: 'red' }] } } })).toBeUndefined()
    expect(limitOf(panel)).toBeUndefined()
    expect(rangeRequests([req()])).toHaveLength(1)
  })
})
