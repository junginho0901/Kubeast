import { describe, expect, it, vi } from 'vitest'

import { ENRICH_STALE_MS } from './useEnrich'
import { usageGraphModel, usageGraphQuery, usageGraphQueryOptions, usageGraphWindow, type UsageGraphTarget } from './usageGraph'
import type { UsageRow } from './facts'

const answer = (vs: number[]) => ({ available: true, results: [{ metric: {}, points: vs.map((v, i) => ({ t: 1000 + i * 60, v })) }] })
const HOUR = 3600
const NOW = Date.parse('2026-12-13T10:00:00Z')

describe('the use graph of an alert card', () => {
  it('asks the use of the one Pod, summed over its containers', () => {
    expect(usageGraphQuery('cpu', 'web', 'api-1')).toBe('sum(rate(container_cpu_usage_seconds_total{namespace="web",pod="api-1",container!="",container!="POD"}[300s]))')
    expect(usageGraphQuery('memory', 'web', 'api-1')).toBe('sum(container_memory_working_set_bytes{namespace="web",pod="api-1",container!="",container!="POD"})')
  })

  it('widens the rate window with a long step', () => {
    expect(usageGraphQuery('cpu', 'web', 'api-1', 900)).toContain('[900s]')
  })

  it('escapes a quote, a backslash and a line break in a name so it cannot end the label value', () => {
    expect(usageGraphQuery('cpu', 'a"b', 'c\\d')).toContain('namespace="a\\"b",pod="c\\\\d"')
    expect(usageGraphQuery('cpu', 'a\nb', 'p')).toContain('namespace="a\\nb"')
    expect(usageGraphQuery('cpu', 'a\nb', 'p')).not.toContain('\n')
  })

  it('reads the span of the alert\'s link: from 15 minutes before it started to its end, an hour at least', () => {
    const w = usageGraphWindow('2026-12-13T05:00:00Z', '2026-12-13T07:00:00Z', NOW)
    expect(w.start).toBe(Date.parse('2026-12-13T04:45:00Z') / 1000)
    expect(w.end).toBe(Date.parse('2026-12-13T07:00:00Z') / 1000)
    expect(w.step).toBe(Math.ceil((w.end - w.start) / 120))
    const firing = usageGraphWindow('2026-12-13T09:50:00Z', null, NOW)
    expect(firing.end).toBe(NOW / 1000)
    expect(firing.end - firing.start).toBe(HOUR)
    expect(firing.step).toBe(60)
  })

  it('reads the last hour when the start does not parse', () => {
    const w = usageGraphWindow('nope', null, NOW)
    expect(w.end - w.start).toBe(HOUR)
  })

  it('draws cpu cores against the request and limit in millicores, with room above the highest', () => {
    const m = usageGraphModel(answer([0.1, 0.25, 0.5]), 'cpu', 200, 500)
    expect(m?.peak).toBe(500)
    expect(m?.last).toBe(500)
    expect(m?.limitY).toBe(9.1)
    expect(m?.requestY).toBe(63.6)
    expect(m?.points).toBe('0,81.8 50,54.5 100,9.1')
  })

  it('marks where the alert started, and says which side when it is outside the samples', () => {
    const at = (s: number) => usageGraphModel(answer([100, 200, 300]), 'memory', null, null, new Date(s * 1000).toISOString())?.started
    expect(at(1030)).toEqual({ x: 25 })
    expect(at(1000)).toEqual({ x: 0 })
    expect(at(1120)).toEqual({ x: 100 })
    expect(at(999)).toEqual({ off: 'before' })
    expect(at(1121)).toEqual({ off: 'after' })
    expect(usageGraphModel(answer([100]), 'memory', null, null, 'nope')?.started).toBeNull()
  })

  it('leaves out a line that is not set', () => {
    const m = usageGraphModel(answer([100, 200]), 'memory', null, 400)
    expect(m?.requestY).toBeNull()
    expect(m?.limitY).toBe(9.1)
  })

  it('keeps the limit line off the top edge and off the request line when they are equal', () => {
    const m = usageGraphModel(answer([100, 200]), 'memory', 400, 400)
    expect(m?.requestY).toBe(9.1)
    expect(m?.limitY).toBe(7.1)
    expect(m!.limitY!).toBeLessThan(m!.requestY!)
    expect(m!.limitY!).toBeGreaterThanOrEqual(0)
  })

  it('draws nothing for an answer with no sample, an unavailable store, or no use at all', () => {
    expect(usageGraphModel(undefined, 'cpu', 1, 1)).toBeNull()
    expect(usageGraphModel({ available: false, results: [] }, 'cpu', 1, 1)).toBeNull()
    expect(usageGraphModel({ available: true, results: [] }, 'cpu', 1, 1)).toBeNull()
    expect(usageGraphModel(answer([0, 0]), 'memory', null, null)).toBeNull()
  })
})

describe('the read of the pressed graph', () => {
  const row: UsageRow = { resource: 'memory', used: 1, request: 1, limit: 2, percentOfLimit: 50, percentOfRequest: 100 }
  const target: UsageGraphTarget = { cluster: 'c1', namespace: 'web', pod: 'api-1', startsAt: '2026-12-13T09:50:00Z', resolvedAt: null }

  it('is kept as the card\'s reads are: 120 s, no retry, no read on focus or on a timer', () => {
    const o = usageGraphQueryOptions('c1', row, target, NOW, vi.fn()) as Record<string, unknown>
    expect(o.staleTime).toBe(ENRICH_STALE_MS)
    expect(o.staleTime).toBe(120_000)
    expect(o.retry).toBe(false)
    expect(o.refetchOnWindowFocus).toBe(false)
    expect(o.refetchOnReconnect).toBe(false)
    expect(o.refetchInterval).toBeUndefined()
  })

  it('does not read without a cluster', () => {
    expect(usageGraphQueryOptions('', row, target, NOW, vi.fn()).enabled).toBe(false)
  })

  it('reads once, with the Pod\'s query over the alert span', async () => {
    const range = vi.fn().mockResolvedValue({ available: true, results: [] })
    const o = usageGraphQueryOptions('c1', row, target, NOW, range)
    const w = usageGraphWindow(target.startsAt, null, NOW)
    expect(range).not.toHaveBeenCalled()
    await o.queryFn({ signal: undefined })
    expect(range).toHaveBeenCalledTimes(1)
    expect(range).toHaveBeenCalledWith('c1', usageGraphQuery('memory', 'web', 'api-1', w.step), w.start, w.end, w.step, undefined, 'alert-enrich')
    expect(o.queryKey).toContain(w.start)
  })
})
