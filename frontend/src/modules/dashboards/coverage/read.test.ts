import { describe, expect, it, vi } from 'vitest'

import type { DashboardEnvelope, DashboardList, DashboardSummary } from '../model'
import { DASHBOARDS_MAX, readCoverage, type CoverageReads } from './read'

const C = 'c1'
const summary = (i: number, cluster = C): DashboardSummary => ({ id: `d${i}`, name: `n${i}`, title: `T${i}`, folder: '', tags: [], scope: { cluster }, visibility: 'shared', owner_user_id: 'u', version: 1, updated_at: '2026-12-11T00:00:00Z' })
const env = (i: number): DashboardEnvelope => ({
  dashboard: { apiVersion: 'v1', kind: 'Dashboard', metadata: { name: `n${i}`, title: `T${i}`, scope: { cluster: C } }, spec: { time: { from: 'now-1h', to: 'now' }, layout: {}, panels: {
    p: { title: 'P', kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'rate(http_requests_total{app="web"}[5m])' }, { refId: 'B', expr: 'x', hide: true }, { refId: 'C', expr: '  ' }] },
    lib: { kind: 'timeseries', libraryPanel: { id: 'l' } },
  } } },
  visibility: 'shared', owner_user_id: 'u', created_at: '', updated_at: '',
})
const reads = (over: Partial<CoverageReads> & { items?: DashboardSummary[]; more?: boolean } = {}) => {
  const items = over.items ?? [summary(1), summary(2), summary(3, 'other')]
  const r = {
    list: vi.fn(async (): Promise<DashboardList> => ({ items, total: items.length, more: over.more ?? false })),
    get: vi.fn(async (id: string) => env(Number(id.slice(1)))),
    deployments: vi.fn(async () => [{ namespace: 'shop', name: 'web' }, { namespace: 'shop', name: 'api' }]),
    rules: vi.fn(async () => ({ available: true, shared: false, rules: [{ name: 'A', type: 'alerting', query: 'up', labels: { severity: 'x' } }, { name: 'R', type: 'recording', query: 'up' }] })),
  }
  return Object.assign(r, over.list ? { list: over.list } : {}, over.get ? { get: over.get } : {}, over.rules ? { rules: over.rules } : {}, over.deployments ? { deployments: over.deployments } : {}) as CoverageReads & typeof r
}

describe('what opening the coverage map reads', () => {
  it('reads the Deployments once and the rules once, and of the dashboards one list and the cluster\'s documents', async () => {
    const r = reads()
    const d = await readCoverage(C, r)
    expect([r.deployments.mock.calls.length, r.rules.mock.calls.length, r.list.mock.calls.length, r.get.mock.calls.length]).toEqual([1, 1, 1, 2])
    expect(d.workloads).toEqual([{ namespace: 'shop', name: 'web' }, { namespace: 'shop', name: 'api' }])
    expect(d.rules.map((x) => x.name)).toEqual(['A'])
    expect(d.rulesRead).toBe(true)
    expect(d.panels.map((p) => [p.dashboardId, p.panel, p.queries.length])).toEqual([['d1', 'p', 1], ['d1', 'lib', 0], ['d2', 'p', 1], ['d2', 'lib', 0]])
  })

  it('reads no rules when none are asked for (no Prometheus)', async () => {
    const r = reads()
    const d = await readCoverage(C, r, undefined, false)
    expect(r.rules).not.toHaveBeenCalled()
    expect(d.rulesRead).toBe(false)
    expect(d.rulesAsked).toBe(false)
    expect(d.rules).toEqual([])
  })

  it('reads at most DASHBOARDS_MAX documents and says it left some out', async () => {
    const items = Array.from({ length: DASHBOARDS_MAX + 5 }, (_, i) => summary(i + 1))
    const r = reads({ items })
    const d = await readCoverage(C, r)
    expect(r.get).toHaveBeenCalledTimes(DASHBOARDS_MAX)
    expect(d.dashboardsLeftOut).toBe(true)
    expect(d.dashboardsRead).toBe(DASHBOARDS_MAX)
    const more = await readCoverage(C, reads({ more: true }))
    expect(more.dashboardsLeftOut).toBe(true)
  })

  it('keeps going when the rules or a document cannot be read, and counts it', async () => {
    const r = reads({ rules: vi.fn(async () => { throw new Error('403') }), get: vi.fn(async (id: string) => { if (id === 'd1') throw new Error('x'); return env(2) }) })
    const d = await readCoverage(C, r)
    expect(d.rulesRead).toBe(false)
    expect(d.dashboardsFailed).toBe(1)
    expect(d.dashboardsRead).toBe(1)
    const none = await readCoverage(C, reads({ rules: vi.fn(async () => ({ available: false })) }))
    expect(none.rulesRead).toBe(false)
  })

  it('reads the dashboards of every cluster too, and says so when the list could not be read', async () => {
    const d = await readCoverage(C, reads({ items: [summary(1), summary(2, '*'), summary(3, 'other')] }))
    expect(d.panels.map((p) => p.dashboardId)).toEqual(['d1', 'd1', 'd2', 'd2'])
    expect(d.listRead).toBe(true)
    const failed = await readCoverage(C, reads({ list: vi.fn(async () => { throw new Error('403') }) }))
    expect(failed.listRead).toBe(false)
    expect(failed.dashboardsFailed).toBe(0)
    expect(failed.panels).toEqual([])
  })

  it('counts the rules a shared store does not show and leaves the hidden ones out of the map', async () => {
    const d = await readCoverage(C, reads({ rules: vi.fn(async () => ({ available: true, shared: true, unlabelled: 3, rules: [{ name: 'H', type: 'alerting', query: '', hidden: true }] })) }))
    expect(d.rulesUnlabelled).toBe(3)
    expect(d.rules).toEqual([])
  })

  it('has no map when the Deployments cannot be read', async () => {
    await expect(readCoverage(C, reads({ deployments: vi.fn(async () => { throw new Error('boom') }) }))).rejects.toThrow('boom')
  })
})

describe("the rules of Kubeast's own alert engine (alerting.mode c)", () => {
  const rule = (over: Record<string, unknown>) => ({ id: '1', cluster_id: C, kind: 'metric', name: 'E', expr: 'rate(http_requests_total{app="api"}[5m])', labels: {}, enabled: true, ...over })

  it('are rules of the map: the enabled metric rules, page after page', async () => {
    const engineRules = vi.fn(async (offset: number): Promise<any> => ({ items: offset === 0 ? [rule({}), rule({ name: 'off', enabled: false })] : [rule({ name: 'Ev', kind: 'event', expr: '' }), rule({ name: 'Two' })], total: 4 }))
    const d = await readCoverage(C, { ...reads(), engineRules })
    expect(d.rules.map((r) => r.name)).toEqual(['A', 'E', 'Two'])
    expect(engineRules.mock.calls.map((c) => c[0])).toEqual([0, 2])
    expect(d.rulesRead).toBe(true)
  })

  it('leave the rules unread when they cannot be read', async () => {
    const d = await readCoverage(C, { ...reads(), engineRules: vi.fn(async () => { throw Object.assign(new Error('no'), { response: { status: 403 } }) }) })
    expect(d.rulesRead).toBe(false)
    expect(d.rulesWhy?.kind).toBe('refused')
    expect(d.rules.map((r) => r.name)).toEqual(['A'])
  })

  it('are not asked when no rules are', async () => {
    const engineRules = vi.fn(async () => ({ items: [], total: 0 }))
    await readCoverage(C, { ...reads(), engineRules }, undefined, false)
    expect(engineRules).not.toHaveBeenCalled()
  })
})
