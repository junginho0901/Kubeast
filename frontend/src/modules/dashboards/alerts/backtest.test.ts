import { beforeEach, describe, expect, it, vi } from 'vitest'

const range = vi.hoisted(() => vi.fn())
vi.mock('../api', () => ({ queryApi: { range } }))

import type { TFunction } from 'i18next'
import { BACKTEST_RANGES, noDataFromAbsent, runBacktest, stepOf, summarize } from './backtest'
import { backtestLines } from './backtestText'
import { inputOf, type RuleInput } from './ruleDraft'

const form = (patch: Partial<RuleInput> = {}): RuleInput => ({ ...inputOf({ expr: 'up == 0', title: 'Down', from: 'panel' }), threshold: 0, ...patch })
const pts = (...ts: number[]) => ts.map((t) => ({ t, v: 1 }))

describe('counting what the rule would have fired', () => {
  const o = { rangeSeconds: 3600, stepSeconds: 60, forSeconds: 300, more: 0, ms: 5 }
  it('counts runs that last as long as the wait, and not shorter ones', () => {
    const r = summarize([{ metric: { pod: 'a' }, points: [...pts(0, 60, 120, 180, 240, 300), ...pts(1000, 1060), ...pts(2000, 2060, 2120, 2180, 2240, 2300, 2360)] }], o)
    expect(r.fired).toBe(2)
    expect(r.longestSeconds).toBe(360)
    expect(r.seriesBreaching).toBe(1)
    expect(r.episodes.map((e) => [e.from, e.to])).toEqual([[0, 300], [2000, 2360]])
  })
  it('splits a series at a gap past one and a half steps', () => {
    const r = summarize([{ points: pts(0, 60, 120, 240, 300, 360) }], { ...o, forSeconds: 0 })
    expect(r.fired).toBe(2)
  })
  it('fires on every run when the wait is none, and says none when no series holds the condition', () => {
    expect(summarize([{ points: pts(10) }], { ...o, forSeconds: 0 }).fired).toBe(1)
    const none = summarize([], o)
    expect(none).toMatchObject({ fired: 0, seriesBreaching: 0, episodes: [] })
  })
  it('lists at most twenty episodes but counts all, in time order', () => {
    const series = Array.from({ length: 30 }, (_, n) => ({ metric: { n: String(n) }, points: pts((30 - n) * 100) }))
    const r = summarize(series, { ...o, forSeconds: 0 })
    expect(r.fired).toBe(30)
    expect(r.episodes).toHaveLength(20)
    expect(r.episodes[0].from).toBeLessThan(r.episodes[19].from)
  })
  it('counts a short run the spacing cannot tell from one that lasted the wait, and says none only of the points read', () => {
    const coarse = { rangeSeconds: 604_800, stepSeconds: 605, forSeconds: 300, more: 0, ms: 5 }
    const r = summarize([{ points: pts(1000) }], coarse)
    expect(r.fired).toBe(0)
    expect(r.unclear).toBe(1)
    expect(summarize([{ points: pts(1000) }], { ...o, forSeconds: 300 }).unclear).toBe(0)
  })
  it('skips points that hold no number', () => {
    expect(summarize([{ points: [{ t: 1, v: null }] }], o).seriesBreaching).toBe(0)
  })
})

describe('the one read', () => {
  beforeEach(() => {
    range.mockReset()
  })
  it('asks the store once, for the alert expression, over the range, with a step that keeps the points near a thousand', async () => {
    range.mockResolvedValue({ available: true, results: [{ metric: {}, points: pts(0, 15) }], more: 3 })
    const a = await runBacktest(form({ forSeconds: 0 }), { cluster: 'c1', rangeSeconds: 86_400, now: 1_700_000_000_500 })
    expect(range).toHaveBeenCalledTimes(1)
    expect(range).toHaveBeenCalledWith('c1', '(up == 0) > 0', 1_700_000_000 - 86_400, 1_700_000_000, stepOf(86_400), undefined, 'other/none')
    expect(stepOf(86_400)).toBe(87)
    expect(stepOf(3600)).toBe(15)
    expect(a.kind).toBe('ok')
    if (a.kind === 'ok') expect(a.result).toMatchObject({ fired: 1, moreSeries: 3, rangeSeconds: 86_400 })
  })
  it('reads nothing for a form that cannot be written or a range off the list', async () => {
    expect(await runBacktest(form({ threshold: null }), { cluster: 'c', rangeSeconds: 3600, now: 0 })).toEqual({ kind: 'invalid' })
    expect(await runBacktest(form(), { cluster: 'c', rangeSeconds: 12_345, now: 0 })).toEqual({ kind: 'invalid' })
    expect(range).not.toHaveBeenCalled()
  })
  it('says so when the cluster has no Prometheus', async () => {
    range.mockResolvedValue({ available: false, results: [] })
    expect(await runBacktest(form(), { cluster: 'c', rangeSeconds: BACKTEST_RANGES[0], now: 0 })).toEqual({ kind: 'unavailable' })
  })
})

describe('the no-data rule is tried by absent() itself', () => {
  beforeEach(() => {
    range.mockReset()
  })
  const ratio = (patch: Partial<RuleInput> = {}) => form({ expr: 'sum(errors) / sum(requests)', noData: true, ...patch })
  it('counts the steps absent() held, not the steps the server left out of the query (a NaN step is no gap for the rule)', async () => {
    // the query's own answer has holes where errors / requests was NaN; absent() of it holds nowhere
    range.mockResolvedValueOnce({ available: true, results: [{ metric: {}, points: pts(0, 60, 600, 660) }] }).mockResolvedValueOnce({ available: true, results: [] })
    const a = await runBacktest(ratio({ forSeconds: 120 }), { cluster: 'c', rangeSeconds: 3600, now: 1_700_000_000_000 })
    expect(range).toHaveBeenCalledTimes(2)
    expect(range.mock.calls[1][1]).toBe('absent(sum(errors) / sum(requests))')
    expect(a.kind === 'ok' && a.result.noData).toEqual({ seconds: 0, fired: 0 })
  })
  it('counts a run of absent() points as long as the wait as one gap', () => {
    const gone = [{ metric: {}, points: [...pts(0, 60, 120, 180), ...pts(1000)] }]
    expect(noDataFromAbsent(gone, { stepSeconds: 60, forSeconds: 180 })).toEqual({ seconds: 300, fired: 1 })
    expect(noDataFromAbsent([], { stepSeconds: 60, forSeconds: 0 })).toEqual({ seconds: 0, fired: 0 })
  })
  it('makes no second read with the rule off, and says unavailable when the second read has no store', async () => {
    range.mockResolvedValue({ available: true, results: [] })
    await runBacktest(form(), { cluster: 'c', rangeSeconds: 3600, now: 0 + 1000 })
    expect(range).toHaveBeenCalledTimes(1)
    range.mockReset()
    range.mockResolvedValueOnce({ available: true, results: [] }).mockResolvedValueOnce({ available: false, results: [] })
    expect(await runBacktest(ratio(), { cluster: 'c', rangeSeconds: 3600, now: 1000 })).toEqual({ kind: 'unavailable' })
  })
})

describe('what a try says when the store left series out', () => {
  const t = ((k: string, p?: Record<string, unknown>) => `${k}${p ? JSON.stringify(p) : ''}`) as unknown as TFunction
  const base = { rangeSeconds: 3600, stepSeconds: 15, seriesBreaching: 0, moreSeries: 0, fired: 0, unclear: 0, longestSeconds: 0, episodes: [], ms: 1 }
  it('does not say "held at none" when 201st and later series were not read', () => {
    const lines = backtestLines(t, { ...base, moreSeries: 40 })
    expect(lines.join('\n')).toContain('btNoneCut')
    expect(lines.join('\n')).not.toContain('btNone{')
    expect(lines.join('\n')).toContain('40')
  })
  it('says none plainly when every series was read', () => {
    expect(backtestLines(t, base).join('\n')).toContain('btNone')
    expect(backtestLines(t, base).join('\n')).not.toContain('btNoneCut')
  })
})
