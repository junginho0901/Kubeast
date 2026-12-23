import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ range: vi.fn(), instant: vi.fn(), logql: vi.fn(), logMetric: vi.fn() }))
vi.mock('../api', () => ({ queryApi: api }))

import { mayReadAgain, readAgain } from './rereadQuery'
import type { ChatChartQuery } from '@/utils/chatChart'
import readAgainSource from './ReadAgain.tsx?raw'

// "Read again": one read of the same query now, through the dashboards' query routes as the person (their grant decides),
// for metrics and log stores only — a trace store is never read a second time, its values come from the tool result alone.

const NOW = Date.parse('2026-12-04T06:00:00Z')
const base: ChatChartQuery = { store: 'prometheus', expr: 'up', title: 'Up', unit: '', range: { from: 'now-1h', to: 'now' }, cluster: 'kind-a', kind: 'timeseries' }

beforeEach(() => { Object.values(api).forEach((f) => f.mockReset()) })

describe('may read again', () => {
  it('metrics and log stores of a known cluster, never a trace store', () => {
    expect(mayReadAgain(base)).toBe(true)
    expect(mayReadAgain({ ...base, store: 'loki', kind: 'logs' })).toBe(true)
    expect(mayReadAgain({ ...base, store: 'victorialogs', kind: 'timeseries' })).toBe(true)
    expect(mayReadAgain({ ...base, store: 'tempo', kind: 'table' })).toBe(false)
    expect(mayReadAgain({ ...base, store: 'tempo', kind: 'timeseries' })).toBe(false)
    expect(mayReadAgain({ ...base, cluster: undefined })).toBe(false)
  })
})

describe('the read', () => {
  it('is one range read of the window now, as many points as a chart draws', async () => {
    api.range.mockResolvedValue({ available: true, results: [{ metric: { pod: 'a' }, points: [{ t: 1, v: 2 }] }] })
    const r = await readAgain(base, NOW)
    expect(api.range).toHaveBeenCalledTimes(1)
    const [cluster, expr, start, end, step] = api.range.mock.calls[0]
    expect([cluster, expr, end - start, step]).toEqual(['kind-a', 'up', 3600, 15])
    expect(r).toMatchObject({ kind: 'series', chart: { series: [{ label: 'pod=a', points: [[1, 2]] }] } })
  })
  it('is one instant read for a table, one line read for logs, one metric read for a log graph', async () => {
    api.instant.mockResolvedValue({ results: [{ metric: { pod: 'a' }, value: 3 }] })
    expect(await readAgain({ ...base, kind: 'table' }, NOW)).toEqual({ kind: 'values', values: { kind: 'table', head: ['series', 'value'], rows: [['pod=a', '3']], more: 0 } })
    api.logql.mockResolvedValue({ lines: [{ ts: 't', line: 'x' }] })
    expect(await readAgain({ ...base, store: 'loki', kind: 'logs', namespace: 'shop' }, NOW)).toMatchObject({ kind: 'values', values: { kind: 'logs' } })
    expect(api.logql.mock.calls[0][7]).toBe('shop')
    api.logMetric.mockResolvedValue({ series: [{ metric: {}, points: [{ t: 1, v: 1 }] }] })
    expect(await readAgain({ ...base, store: 'loki', kind: 'timeseries' }, NOW)).toMatchObject({ kind: 'series' })
    expect([api.instant, api.logql, api.logMetric].map((f) => f.mock.calls.length)).toEqual([1, 1, 1])
  })
  it('is null when nothing comes back, and refuses a trace store before any read', async () => {
    api.range.mockResolvedValue({ available: true, results: [] })
    expect(await readAgain(base, NOW)).toBeNull()
    await expect(readAgain({ ...base, store: 'tempo', kind: 'table' }, NOW)).rejects.toThrow()
    expect(Object.values(api).reduce((n, f) => n + f.mock.calls.length, 0)).toBe(1)
  })
})

describe('the button', () => {
  it('reads only when pressed: no effect starts a read, and nothing is kept', () => {
    expect(readAgainSource).not.toMatch(/useEffect/)
    expect(readAgainSource).toMatch(/onClick=\{press\}/)
    expect(readAgainSource).not.toMatch(/localStorage|sessionStorage|setInterval|setTimeout/)
    expect(readAgainSource).toMatch(/if \(!captured \|\| !mayReadAgain\(query\)\) return null/)
  })
})
