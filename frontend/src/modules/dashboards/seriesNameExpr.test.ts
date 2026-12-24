import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn() }))
vi.mock('./api', () => ({ queryApi: api, QUERY_BASE: '/obs', dashboardsApi: {} }))

import { runRequest, seriesResult } from './queries'

// A Prometheus series with no labels and no legend of its own has nothing to be called by but "{}", which two such
// series cannot be told apart by: it is called by the query that made it. Other series names stay as they were.

const END = 1_000
const base = { kind: 'prometheus' as const, cluster: 'c', start: 0, end: END, step: 30 }

beforeEach(() => {
  api.range.mockReset()
  api.instant.mockReset()
})

describe('the name of a series with no labels', () => {
  it('is the query, for two stat queries of one panel', async () => {
    api.instant.mockImplementation(async (_c: string, expr: string) => ({ available: true, results: [{ metric: {}, value: expr === 'sum(up)' ? 3 : 4 }] }))
    const a = await runRequest({ ...base, refId: 'A', expr: 'sum(up)', instant: true } as never)
    const b = await runRequest({ ...base, refId: 'B', expr: 'count(up)', instant: true } as never)
    expect([a.frames[0].name, b.frames[0].name]).toEqual(['sum(up)', 'count(up)'])
  })

  it('is the query for a range read too, and for the automatic legend', async () => {
    api.range.mockResolvedValue({ available: true, results: [{ metric: {}, points: [{ t: 0, v: 1 }] }] })
    const own = await runRequest({ ...base, refId: 'A', expr: 'sum(rate(x[5m]))', instant: false } as never)
    const auto = await runRequest({ ...base, refId: 'A', expr: 'sum(rate(x[5m]))', legend: '__auto', instant: false } as never)
    expect([own.frames[0].name, auto.frames[0].name]).toEqual(['sum(rate(x[5m]))', 'sum(rate(x[5m]))'])
  })

  it('stays what the legend or the labels say when they say something', async () => {
    api.instant.mockResolvedValue({ available: true, results: [{ metric: {}, value: 1 }, { metric: { __name__: 'up' }, value: 1 }, { metric: { job: 'api' }, value: 1 }] })
    const named = await runRequest({ ...base, refId: 'A', expr: 'up or vector(1)', instant: true } as never)
    expect(named.frames.map((f) => f.name)).toEqual(['up or vector(1)', 'up', '{job="api"}'])
    api.instant.mockResolvedValue({ available: true, results: [{ metric: {}, value: 1 }] })
    const legend = await runRequest({ ...base, refId: 'A', expr: 'sum(up)', legend: 'all pods', instant: true } as never)
    expect(legend.frames[0].name).toBe('all pods')
  })
})

describe('the other stores', () => {
  it('seriesResult without a query keeps "{}", as the LogQL and TraceQL metric reads call it', () => {
    expect(seriesResult({ refId: 'A', end: END }, [{ metric: {}, value: 1 }], 0).frames[0].name).toBe('{}')
    expect(seriesResult({ refId: 'A', end: END }, [{ metric: {}, value: 1 }], 0, 'sum(up)').frames[0].name).toBe('sum(up)')
  })
})
