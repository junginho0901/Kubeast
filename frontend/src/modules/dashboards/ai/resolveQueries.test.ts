import { describe, expect, it } from 'vitest'

import type { Panel } from '../model'
import { resolveQueries } from './resolveQueries'

// The explanation reads a panel's queries through the query pool, which knows no variable: what it is sent is what the
// preview sends, with the dashboard's variables and the range's own written in (K6).

const TO = Date.UTC(2026, 11, 3, 6, 0, 0)
const ctx = {
  cluster: 'kind-a', fromMs: TO - 6 * 3_600_000, toMs: TO,
  scope: {
    variables: [
      { name: 'namespace', kind: 'query', value: ['web'], text: ['web'], options: ['web', 'db'] },
      { name: 'note', kind: 'textbox', value: ['x y'], text: ['x y'], options: [] },
    ],
    fromMs: TO - 6 * 3_600_000, toMs: TO,
  },
  utcOffsetSec: 0,
}
const panel: Panel = { kind: 'timeseries', title: 'p', queries: [] }

describe('the queries an explanation reads', () => {
  it('have the variable and $__rate_interval written in, as the preview sends them', () => {
    const [q] = resolveQueries(panel, ctx, [{ refId: 'A', store: 'prometheus', expr: 'sum(rate(http_requests_total{namespace="$namespace"}[$__rate_interval]))' }])
    expect(q.expr).toBe('sum(rate(http_requests_total{namespace="web"}[1m0s]))')
    expect(q.expr).not.toContain('$')
  })

  it('have them written into a count of log lines or of spans too, which the server reads as well', () => {
    const [logs, spans] = resolveQueries(panel, ctx, [
      { refId: 'A', store: 'loki', expr: 'sum(count_over_time({namespace="$namespace"}[$__auto]))' },
      { refId: 'B', store: 'tempo', expr: '{ resource.k8s.namespace.name = "$namespace" } | rate()' },
    ])
    expect(logs.expr).toMatch(/^sum\(count_over_time\(\{namespace="web"\}\[\d+\w+\]\)\)$/)
    expect(spans.expr).toBe('{ resource.k8s.namespace.name = "web" } | rate()')
  })

  it('have it written into the log lines a logs panel draws too, whose levels the editor reads', () => {
    const [q] = resolveQueries({ ...panel, kind: 'logs' }, ctx, [{ refId: 'A', store: 'loki', expr: '{namespace="$namespace"} | level="error"' }])
    expect(q.expr).toBe('{namespace="web"} | level="error"')
  })

  it('keep what the panel does not send: a hidden query and one of another store stay as they are', () => {
    const queries = [{ refId: 'A', store: 'loki', expr: '{namespace="$namespace"}' }, { refId: 'B', store: 'prometheus', expr: 'up{n="$namespace"}', hide: true }]
    expect(resolveQueries(panel, ctx, queries)).toEqual(queries)
  })

  it('are not read at all when a textbox value would stand for a name', () => {
    const [q] = resolveQueries(panel, ctx, [{ refId: 'A', store: 'prometheus', expr: 'up{job="web"} and on() vector($note)' }])
    expect(q.expr).toBe('')
  })
})
