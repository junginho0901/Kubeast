import { describe, expect, it } from 'vitest'

import { panelRequests, type PanelContext } from './queries'
import type { Panel } from './model'

// The panels of a Grafana dashboard of Tempo and Loki as dashboards-service imports them
// (services/dashboards-service-go/internal/importer/grafana/testdata/tempo-loki-panels.json): each target's own keys
// stay beside its query (ext), and the screens read them as Grafana does — a Loki target's queryType instant, a Tempo
// search's limit and spans per spanset — and draw every one of its six panels.

const TO = Date.UTC(2026, 11, 4, 1, 0, 0)
const FROM = TO - 3_600_000
const ID = '0af7651916cd43dd8448eb211c80319c'
const ctx: PanelContext = {
  cluster: 'kind-a', fromMs: FROM, toMs: TO, widthPx: 600, dashboard: 'd-cart', utcOffsetSec: 0,
  scope: { variables: [{ name: 'traceId', kind: 'textbox', value: [ID], text: [ID], options: [] }], fromMs: FROM, toMs: TO },
}
const tempoDs = { type: 'tempo', uid: 'tempo' }
const lokiDs = { type: 'loki', uid: 'loki' }

const IMPORTED: Record<string, Panel> = {
  p1: { kind: 'traces', title: 'The trace', queries: [{ refId: 'A', store: 'tempo', expr: '$traceId', ext: { datasource: tempoDs, limit: 20, queryType: 'traceql', tableType: 'traces' } }] },
  p2: { kind: 'table', title: 'Failed requests', queries: [{ refId: 'A', store: 'tempo', expr: '{ resource.service.name = "cart" && status = error }', ext: { datasource: tempoDs, limit: 50, spss: 5, queryType: 'traceql', tableType: 'traces' } }] },
  p3: { kind: 'timeseries', title: 'Requests by route', queries: [{ refId: 'A', store: 'tempo', expr: '{ resource.service.name = "cart" } | rate() by (span.http.route)', ext: { datasource: tempoDs, metricsQueryType: 'range', queryType: 'traceql', step: '1m' } }] },
  p4: { kind: 'timeseries', title: 'Error lines by pod', queries: [{ refId: 'A', store: 'loki', expr: 'sum by (pod) (count_over_time({namespace="web"} |= "error" [$__auto]))', legend: '{{pod}}', ext: { datasource: lokiDs, editorMode: 'code', queryType: 'range' } }] },
  p5: { kind: 'stat', title: 'Error lines', queries: [{ refId: 'A', store: 'loki', expr: 'sum(count_over_time({namespace="web"} |= "error" [$__range]))', ext: { datasource: lokiDs, editorMode: 'code', queryType: 'instant' } }] },
  p6: { kind: 'logs', title: 'Error lines', queries: [{ refId: 'A', store: 'loki', expr: '{namespace="web"} |= "error"', ext: { datasource: lokiDs, queryType: 'range' } }] },
}

describe('a Grafana dashboard of Tempo and Loki panels, as imported', () => {
  it('reads each target as Grafana does, and sends every one of its queries', () => {
    const sent = Object.fromEntries(Object.entries(IMPORTED).map(([name, p]) => [name, panelRequests(p, ctx)[0]]))
    expect(Object.values(sent).filter((r) => r.kind === 'skipped')).toEqual([])
    expect(sent.p1).toEqual({ kind: 'trace', refId: 'A', cluster: 'kind-a', traceId: ID, dashboard: 'd-cart' })
    expect(sent.p2).toMatchObject({ kind: 'traceSearch', limit: 50, spss: 5 })
    expect(sent.p3).toMatchObject({ kind: 'traceMetric', expr: '{ resource.service.name = "cart" } | rate() by (span.http.route)' })
    expect(sent.p4).toMatchObject({ kind: 'logMetric', instant: false, legend: '{{pod}}' })
    expect(sent.p5).toMatchObject({ kind: 'logMetric', instant: true, expr: 'sum(count_over_time({namespace="web"} |= "error" [3600s]))' })
    expect(sent.p6).toMatchObject({ kind: 'logs', expr: '{namespace="web"} |= "error"' })
  })
})
