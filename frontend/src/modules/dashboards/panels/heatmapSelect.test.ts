import { describe, expect, it } from 'vitest'

import type { FoundTrace } from '../api'
import type { Frame } from '../queries'
import type { Panel } from '../model'
import { obsSourcesOf, type ObsSources } from '@/utils/obsSources'
import type { HeatGrid } from './distribution'
import { commonLabels, durationBoundsMs, durationQuery, presetsOf, scopeFilter, summaryPlan, summaryScopeOf, selectionOf, summarizeTraces, tracePlan, windowOf, type PresetInput } from './heatmapSelect'

const pt = (x: number, y: number, w = 100, h = 100) => ({ x, y, fx: x / w, fy: y / h })
const rows = [0.1, 0.5, 1, Infinity].map((u) => ({ label: String(u), upper: u }))
const grid = { times: [100, 160, 220, 280], rows, cells: [], max: 1, fromLe: true, turned: true, folded: false, notes: [] } as unknown as HeatGrid
const on = (over: Partial<Record<string, unknown>> = {}): ObsSources => obsSourcesOf({
  cluster: 'c', permissionsReady: true, can: () => true, prometheus: { available: true } as never,
  features: { prometheus: { enabled: true }, logSearch: { enabled: true, clusters: ['c'] }, traceStore: { enabled: true, clusters: ['c'] }, ...over } as never,
})
const frame = (labels: Record<string, string>): Frame => ({ refId: 'A', name: 'a', labels, times: [100], values: [1] })
const panel = { kind: 'heatmap', queries: [{ refId: 'A', store: 'prometheus', expr: 'sum by (le) (rate(x_bucket[5m]))' }] } as Panel
const input = (o: Partial<PresetInput> = {}): PresetInput => ({ panel, cluster: 'c', sources: on(), grid, frames: [frame({ namespace: 'shop', le: '1' }), frame({ namespace: 'shop', le: '2' })], unit: 's', selection: { c0: 1, c1: 2, r0: 1, r1: 2 }, fromMs: 0, toMs: 400_000, ...o })

describe('the dragged area', () => {
  it('is a click when both sides are short, else cells with the top row last', () => {
    expect(selectionOf(pt(10, 10), pt(12, 12), 4, 4)).toBeNull()
    expect(selectionOf(pt(10, 10), pt(60, 60), 4, 4)).toEqual({ c0: 0, c1: 2, r0: 1, r1: 3 })
    expect(selectionOf(pt(60, 60), pt(10, 10), 4, 4)).toEqual({ c0: 0, c1: 2, r0: 1, r1: 3 })
    expect(selectionOf(pt(0, 0), pt(500, 500), 4, 4)).toEqual({ c0: 0, c1: 3, r0: 0, r1: 3 })
    expect(selectionOf(pt(0, 0), pt(50, 50), 0, 4)).toBeNull()
  })
  it('covers from its first column to the end of its last', () => {
    expect(windowOf(grid.times, { c0: 1, c1: 2, r0: 0, r1: 0 }, 0, 400_000)).toEqual({ fromMs: 160_000, toMs: 280_000 })
    expect(windowOf(grid.times, { c0: 3, c1: 3, r0: 0, r1: 0 }, 0, 400_000)).toEqual({ fromMs: 280_000, toMs: 340_000 })
    expect(windowOf([], { c0: 0, c1: 0, r0: 0, r1: 0 }, 0, 1)).toBeNull()
  })
})

describe('the durations of the rows', () => {
  it('takes the bound below the lowest row and leaves the +Inf row open', () => {
    expect(durationBoundsMs(rows, { c0: 0, c1: 0, r0: 1, r1: 2 }, 's')).toEqual({ loMs: 100, hiMs: 1000 })
    expect(durationBoundsMs(rows, { c0: 0, c1: 0, r0: 3, r1: 3 }, 's')).toEqual({ loMs: 1000, hiMs: null })
    expect(durationBoundsMs(rows, { c0: 0, c1: 0, r0: 0, r1: 0 }, 'ms')).toEqual({ loMs: 0, hiMs: 0.1 })
  })
  it('has none for a unit that is not a time or a row of no bound', () => {
    expect(durationBoundsMs(rows, { c0: 0, c1: 0, r0: 0, r1: 1 }, 'bytes')).toBeNull()
    expect(durationBoundsMs(rows, { c0: 0, c1: 0, r0: 0, r1: 1 }, undefined)).toBeNull()
    expect(durationBoundsMs([{ label: 'a', upper: null }], { c0: 0, c1: 0, r0: 0, r1: 0 }, 's')).toBeNull()
  })
  it('writes the TraceQL', () => {
    expect(durationQuery({ loMs: 100, hiMs: 1000 })).toBe('{ duration > 100ms && duration <= 1000ms }')
    expect(durationQuery({ loMs: 1000, hiMs: null })).toBe('{ duration > 1000ms }')
    expect(durationQuery({ loMs: 0, hiMs: 0.1 })).toBe('{ duration <= 100us }')
  })
})

describe('where an area can go', () => {
  it('offers the three when every source is on', () => {
    const p = presetsOf(input())
    expect(p.map((x) => x.id)).toEqual(['traces', 'logs', 'metrics'])
    expect(new URLSearchParams(p[0].href.split('?')[1]).get('expr')).toBe('{ duration > 100ms && duration <= 1000ms }')
    expect(p[0].href).toContain('cluster=c')
  })
  it('hides a destination whose source is off, unknown, unreadable or cannot be written', () => {
    expect(presetsOf(input({ sources: on({ traceStore: { enabled: false, clusters: [] } }) })).map((x) => x.id)).toEqual(['logs', 'metrics'])
    expect(presetsOf(input({ sources: obsSourcesOf({ cluster: 'c', features: undefined, prometheus: undefined, permissionsReady: true, can: () => true }) }))).toEqual([])
    expect(presetsOf(input({ sources: obsSourcesOf({ cluster: 'c', features: { logSearch: { enabled: true, clusters: ['c'] }, traceStore: { enabled: true, clusters: ['c'] }, prometheus: { enabled: true } } as never, prometheus: { available: true } as never, permissionsReady: true, can: () => false }) })).map((x) => x.id)).toEqual(['metrics'])
    expect(presetsOf(input({ unit: 'bytes' })).map((x) => x.id)).toEqual(['logs', 'metrics'])
    expect(presetsOf(input({ frames: [frame({ namespace: 'a' }), frame({ namespace: 'b' })] })).map((x) => x.id)).toEqual(['traces', 'metrics'])
    expect(presetsOf(input({ panel: { kind: 'heatmap', queries: [{ refId: 'A', expr: 'rate(x{ns="$ns"}[5m])' }] } as Panel })).map((x) => x.id)).toEqual(['traces', 'logs'])
    const named = presetsOf(input({ panel: { kind: 'heatmap', queries: [{ refId: 'A', expr: 'up', source: 'long term' }] } as Panel }))
    expect(named.find((x) => x.id === 'metrics')?.href).toContain('source=long+term')
    expect(presetsOf(input({ cluster: '' }))).toEqual([])
  })
  it('does not write a namespace that is not a name', () => {
    expect(presetsOf(input({ frames: [frame({ namespace: 'a"} or {x="' })] })).map((x) => x.id)).toEqual(['traces', 'metrics'])
  })
  it('plans no trace read for a store that is not Tempo', () => {
    expect(tracePlan(input({ sources: on({ traceStore: { enabled: true, clusters: ['c'], backend: 'jaeger' } }) }))).toBeNull()
    expect(tracePlan(input())?.q).toContain('duration')
  })
  it('keeps the labels all series share', () => {
    expect(commonLabels([frame({ a: '1', le: '1', __name__: 'x' }), frame({ a: '1', b: '2', le: '2' })])).toEqual({ a: '1' })
  })
})

describe('the trace search of the summary button', () => {
  it('narrows to the service and the namespace the series share', () => {
    const f = [frame({ namespace: 'shop', service_name: 'web', le: '1' }), frame({ namespace: 'shop', service_name: 'web', le: '2' })]
    expect(summaryScopeOf(f)).toEqual({ service: 'web', namespace: 'shop' })
    expect(summaryPlan(input({ frames: f }))?.q).toBe('{ resource.service.name = "web" && resource.k8s.namespace.name = "shop" && duration > 100ms && duration <= 1000ms }')
  })
  it('narrows by the namespace alone, and leaves the Explore link of the durations as it was', () => {
    const p = summaryPlan(input())
    expect(p?.scope).toEqual({ namespace: 'shop' })
    expect(p?.q).toBe('{ resource.k8s.namespace.name = "shop" && duration > 100ms && duration <= 1000ms }')
    expect(tracePlan(input())?.q).toBe('{ duration > 100ms && duration <= 1000ms }')
  })
  it('is not narrowed, and says so by an empty scope, when the series name neither or differ', () => {
    expect(summaryPlan(input({ frames: [frame({ le: '1' })] }))?.scope).toEqual({})
    expect(summaryPlan(input({ frames: [frame({ le: '1' })] }))?.q).toBe('{ duration > 100ms && duration <= 1000ms }')
    expect(summaryPlan(input({ frames: [frame({ namespace: 'a', service_name: 'x' }), frame({ namespace: 'b', service_name: 'y' })] }))?.scope).toEqual({})
  })
  it('does not write a service or a namespace that is not a plain name', () => {
    expect(summaryScopeOf([frame({ service_name: 'a" || {x="', namespace: 'A"}' })])).toEqual({})
    expect(scopeFilter({})).toEqual([])
  })
  it('plans nothing when the traces cannot be searched', () => {
    expect(summaryPlan(input({ unit: 'bytes' }))).toBeNull()
  })
})

describe('the summary of found traces', () => {
  const span = (name: string, ms: number, svc?: string) => ({ spanId: name, name, start: '', durationMs: ms, attributes: svc ? { 'service.name': svc } : undefined })
  const found: FoundTrace[] = [
    { traceId: 'a', matched: 1, spans: [span('GET /x', 300, 'web')] },
    { traceId: 'b', matched: 1, spans: [span('GET /x', 900, 'web')] },
    { traceId: 'c', matched: 1, spans: [span('db', 500)] },
  ]
  it('counts by code', () => {
    expect(summarizeTraces(found, 20)).toEqual({ traces: 3, atLimit: false, spans: 3, minMs: 300, p50Ms: 500, maxMs: 900, names: [{ name: 'GET /x', count: 2 }, { name: 'db', count: 1 }], services: [{ name: 'web', count: 2 }], slowestTraceId: 'b' })
  })
  it('says there may be more at the limit and nothing for no span', () => {
    expect(summarizeTraces(found, 3)?.atLimit).toBe(true)
    expect(summarizeTraces([])).toBeNull()
  })
})
