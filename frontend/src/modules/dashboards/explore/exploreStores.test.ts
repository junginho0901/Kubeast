import { describe, expect, it } from 'vitest'

import type { ClusterFeatures, PrometheusStatus } from '@/services/api/types'
import { obsSourcesOf } from '@/utils/obsSources'
import { storeStanding, storesOffered } from './explorePanel'

// Which stores Explore offers: only those the cluster has, logs and traces only to a person who may read pods.

const READ = 'resource.pod.read'
const features = (over: Partial<ClusterFeatures> = {}) => over as ClusterFeatures
const prom = { available: true } as PrometheusStatus
const NO_PROM = { available: false } as PrometheusStatus
const logs = { logSearch: { enabled: true, clusters: ['c'], backend: 'loki' } } as Partial<ClusterFeatures>
const traces = { traceStore: { enabled: true, clusters: ['c'] } } as Partial<ClusterFeatures>

function sources(f: ClusterFeatures | undefined, p: PrometheusStatus | undefined, granted: string[] = [READ]) {
  return obsSourcesOf({ cluster: 'c', features: f, prometheus: p, permissionsReady: true, can: (x) => granted.includes(x) })
}

describe('the stores Explore offers', () => {
  it('offers metrics alone, logs alone, traces alone, and nothing', () => {
    expect(storesOffered(sources(features(), prom))).toEqual(['prometheus'])
    expect(storesOffered(sources(features(logs), NO_PROM))).toEqual(['loki'])
    expect(storesOffered(sources(features(traces), NO_PROM))).toEqual(['tempo'])
    expect(storesOffered(sources(features(), NO_PROM))).toEqual([])
  })

  it('offers the three together in Explore order, with VictoriaLogs in the place of Loki', () => {
    expect(storesOffered(sources(features({ ...logs, ...traces }), prom))).toEqual(['prometheus', 'loki', 'tempo'])
    const vl = { logSearch: { enabled: true, clusters: ['c'], backend: 'victorialogs' } } as Partial<ClusterFeatures>
    expect(storesOffered(sources(features(vl), prom))).toEqual(['prometheus', 'victorialogs'])
  })

  it('leaves logs and traces out for a person without the pod read grant', () => {
    const s = sources(features({ ...logs, ...traces }), prom, [])
    expect(storesOffered(s)).toEqual(['prometheus'])
    expect(storeStanding(s, 'loki')).toBe('missing')
    expect(storeStanding(s, 'tempo')).toBe('missing')
    expect(storeStanding(s, 'prometheus')).toBe('ok')
  })

  it('does not call a store missing while the answer that decides it is not in', () => {
    const s = sources(undefined, undefined)
    for (const store of ['prometheus', 'loki', 'tempo'] as const) expect(storeStanding(s, store)).toBe('wait')
    expect(storesOffered(s)).toEqual([])
  })

  it('waits for the permission matrix before it calls logs or traces missing', () => {
    const s = obsSourcesOf({ cluster: 'c', features: features(logs), prometheus: prom, permissionsReady: false, can: () => false })
    expect(storeStanding(s, 'loki')).toBe('wait')
  })

  it('calls a store the cluster lacks missing', () => {
    const s = sources(features(logs), NO_PROM)
    expect(storeStanding(s, 'prometheus')).toBe('missing')
    expect(storeStanding(s, 'tempo')).toBe('missing')
    expect(storeStanding(s, 'loki')).toBe('ok')
    expect(storeStanding(s, 'victorialogs')).toBe('ok')
  })
})
