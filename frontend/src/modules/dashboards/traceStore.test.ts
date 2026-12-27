import { describe, expect, it } from 'vitest'

import { panelRequests, type PanelContext } from './queries'
import type { Panel } from './model'
import { traceBackendOf, traceStoreOf } from './useTraceStore'
import type { ClusterFeatures } from '@/services/api'
import enModule from './locales/en.json'
import koModule from './locales/ko.json'

// A cluster's trace store is Tempo unless its /cluster/features names another; a TraceQL search or metrics query goes
// to a Tempo, a VictoriaTraces or a Jaeger cluster (the server turns a search for Jaeger); a metrics query is not sent
// to Jaeger, with the reason said; a trace ID is read on every store.

const TO = Date.UTC(2026, 11, 8, 1, 0, 0)
const FROM = TO - 3_600_000
const ID = '0af7651916cd43dd8448eb211c80319c'
const ctx: PanelContext = { cluster: 'kind-a', fromMs: FROM, toMs: TO, widthPx: 600, scope: { variables: [], fromMs: FROM, toMs: TO } }

const search: Panel = { kind: 'table', title: 'Failed', queries: [{ refId: 'A', store: 'tempo', expr: '{ resource.service.name = "cart" && status = error }' }] }
const metrics: Panel = { kind: 'timeseries', title: 'Rate', queries: [{ refId: 'A', store: 'tempo', expr: '{ resource.service.name = "cart" } | rate()' }] }
const byId: Panel = { kind: 'traces', title: 'Trace', queries: [{ refId: 'A', store: 'tempo', expr: ID }] }

const features = (traceStore?: ClusterFeatures['traceStore']) => ({ traceStore }) as ClusterFeatures

describe('the trace store of a cluster', () => {
  it('is Tempo unless the cluster names another', () => {
    expect(traceBackendOf(undefined)).toBe('tempo')
    expect(traceBackendOf(features())).toBe('tempo')
    expect(traceBackendOf(features({ enabled: true, clusters: ['self'] }))).toBe('tempo')
    expect(traceBackendOf(features({ enabled: true, clusters: ['self'], backend: 'jaeger' }))).toBe('jaeger')
    expect(traceBackendOf(features({ enabled: true, clusters: ['self'], backend: 'victoriatraces' }))).toBe('victoriatraces')
  })
})

describe('a cluster the answer does not name because the registry was not read', () => {
  it('has a store of an unknown kind, not Tempo', () => {
    expect(traceStoreOf(features({ enabled: true, clusters: [], clustersUnread: true }), 'kind-a')).toBe('unreadable')
    expect(traceStoreOf(features({ enabled: true, clusters: ['kind-a'], clustersUnread: true }), 'kind-a')).toBe('tempo')
    expect(traceStoreOf(features({ enabled: true, clusters: ['other'] }), 'kind-a')).toBe('tempo')
  })
})

describe('a TraceQL query on the cluster the panel is drawn on', () => {
  it('is sent to Tempo, to VictoriaTraces and where the kind is not set', () => {
    for (const traceStore of [undefined, 'tempo', 'victoriatraces'] as const) {
      expect(panelRequests(search, { ...ctx, traceStore })[0].kind).toBe('traceSearch')
      expect(panelRequests(metrics, { ...ctx, traceStore })[0].kind).toBe('traceMetric')
    }
  })

  it('sends a search to Jaeger, which the server turns into a Jaeger query', () => {
    expect(panelRequests(search, { ...ctx, traceStore: 'jaeger' })[0]).toMatchObject({ kind: 'traceSearch', cluster: 'kind-a' })
  })

  it('does not send a metrics query to Jaeger, and says which store that is', () => {
    expect(panelRequests(metrics, { ...ctx, traceStore: 'jaeger' })[0]).toEqual({ kind: 'skipped', refId: 'A', reason: 'traceStore', store: 'tempo', installed: 'jaeger' })
  })

  it('leaves a trace ID read on Jaeger', () => {
    expect(panelRequests(byId, { ...ctx, traceStore: 'jaeger' })[0]).toMatchObject({ kind: 'trace', traceId: ID })
  })

  it('sends nothing to a store whose kind could not be read, and says so; a trace ID is still read', () => {
    for (const p of [search, metrics]) {
      expect(panelRequests(p, { ...ctx, traceStore: 'unreadable' })[0]).toEqual({ kind: 'skipped', refId: 'A', reason: 'storeUnreadable', store: 'tempo' })
    }
    expect(panelRequests(byId, { ...ctx, traceStore: 'unreadable' })[0]).toMatchObject({ kind: 'trace', traceId: ID })
    const logs: Panel = { kind: 'logs', title: 'Lines', queries: [{ refId: 'A', store: 'loki', expr: '{a="b"}' }] }
    expect(panelRequests(logs, { ...ctx, logStore: 'unreadable' })[0]).toEqual({ kind: 'skipped', refId: 'A', reason: 'storeUnreadable', store: 'loki' })
  })

  it('has its reason in en and ko alike', () => {
    for (const m of [enModule, koModule]) {
      expect(m.dashboards.panel.skippedTraceStore).toContain('{{installed}}')
      expect(m.dashboards.panel.skippedStoreUnreadable).toContain('{{store}}')
      expect(m.dashboards.explore.jaegerTraceQL.length).toBeGreaterThan(0)
      expect(m.dashboards.explore.storeUnreadable.length).toBeGreaterThan(0)
    }
  })
})
