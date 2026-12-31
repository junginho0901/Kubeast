// The answers the saved looks are drawn with: made up from the query's text alone, so the same panel always has the
// same numbers. Nothing here is read from a cluster.

import type { Panel } from '../model'
import type { Frame } from '../queries'
import type { PanelResult } from '../panels/common'

export const FROM_MS = Date.UTC(2026, 0, 15, 0, 0, 0)
export const TO_MS = FROM_MS + 3_600_000
const STEP = 300
const POINTS = 8

function seed(text: string): () => number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return () => {
    h = Math.imul(h ^ (h >>> 13), 1540483477)
    return (h >>> 0) / 4294967296
  }
}

const times = Array.from({ length: POINTS }, (_, i) => FROM_MS / 1000 + i * STEP)

const PODS = ['web-a', 'web-b', 'canary-c']

/** Other answers than the usual one: series that end in no value, many series, a long range. */
export type DataShape = 'nulls' | 'many' | 'long' | 'labelled' | 'stamps'

function series(refId: string, text: string, mapped: boolean, gaps: boolean, shape?: DataShape): Frame[] {
  const pods = shape === 'many' ? Array.from({ length: 14 }, (_, i) => `web-${String(i).padStart(2, '0')}`) : shape === 'long' ? PODS.slice(0, 1) : PODS
  const at = shape === 'long' ? Array.from({ length: 130 }, (_, i) => FROM_MS / 1000 + i * 27) : times
  const step = shape === 'long' ? 27 : STEP
  return pods.map((pod, k) => {
    const next = seed(`${text}|${refId}|${pod}`)
    const values = at.map((_, i): number | null => {
      // the first series ends in no value and the second holds none
      if (shape === 'nulls' && (k === 1 || (k === 0 && i === at.length - 1))) return null
      if (gaps && k === 1 && (i === 4 || i === 5)) return null
      if (mapped) return Math.floor(next() * 2)
      // times in milliseconds: recent ones, zero and a day before 1970
      if (shape === 'stamps') return k === 0 ? TO_MS - 90_000 - (at.length - 1 - i) * 61_000 : k === 1 ? 0 : -86_400_000
      // whole and broken numbers, a zero and a negative one
      if (k === 2 && i === 2) return 0
      if (k === 2 && i === 3) return -12.5
      return Math.round(next() * 100000 * 10 ** (k % 3)) / 1000
    })
    return { refId, name: pod, labels: { pod, namespace: 'shop', code: ['200', '503', '404'][k % 3] }, times: at, values, step, end: TO_MS / 1000 }
  })
}

const named = (refId: string, name: string, at: number[], values: (number | null)[], labels: Record<string, string> = {}): Frame => ({ refId, name, labels, times: at, values })

/** The frames a kind is drawn from, for each of the panel's queries. */
function framesOf(panel: Panel, shape?: DataShape): Frame[] {
  const mapped = (panel.fieldDefaults?.mappings?.length ?? 0) > 0 || (panel.overrides ?? []).some((o) => 'mappings' in o.set)
  const queries = panel.queries?.length ? panel.queries : [{ refId: 'A', expr: 'up' }]
  return queries.flatMap((q, n): Frame[] => {
    if (q.hide) return []
    const text = `${n}:${q.expr ?? ''}`
    switch (panel.kind) {
      case 'nativehistogram': {
        const sample = (t: number, k: number) => ({ t, count: 60 + k, sum: 12.5, buckets: [
          { rule: 3, lower: -0.001, upper: 0.001, count: 4 }, { rule: 0, lower: 0.5, upper: 1, count: 30 + k }, { rule: 0, lower: 1, upper: 2, count: 20 }, { rule: 0, lower: 4, upper: 8, count: 6 },
        ] })
        // one sample is bars, many are a grid of time by bucket
        return [
          { ...named(q.refId, 'instant', [times[0]], [null]), histograms: [sample(times[0], 0)] },
          { ...named(q.refId, 'ranged', times, times.map(() => null)), step: STEP, histograms: times.map((t, i) => sample(t, i * 3)) },
        ]
      }
      case 'heatmap':
        return ['0.1', '0.5', '1', '+Inf'].map((le, k) => {
          const next = seed(`${text}|${le}`)
          return named(q.refId, le, times, times.map(() => Math.round(next() * 50) + k * 50), { le })
        })
      case 'candlestick':
        return ['open', 'high', 'low', 'close', 'volume'].map((role, k) => {
          const next = seed(`${text}|candle`)
          return named(q.refId, role, times, times.map((_, i) => Math.round(100 + i * 3 + next() * 40 + [0, 30, -30, 5, 900][k] * (i % 2 ? 1 : 0.9))), {})
        })
      case 'trend':
      case 'xychart':
        return [
          named(q.refId, 'x', times, times.map((_, i) => i * 10), { pod: 'x' }),
          ...series(q.refId, text, mapped, false).slice(0, 2),
        ]
      case 'geomap':
        return PODS.map((pod, k) => named(q.refId, pod, times, times.map(() => 10 * (k + 1)), { pod, latitude: String(37.5 - k * 3), longitude: String(127 + k * 5), country: ['KR', 'US', 'JP'][k] }))
      case 'flamegraph':
        return ['root', 'root;handler', 'root;handler;db', 'root;gc'].map((stack, k) => named(q.refId, stack, times, times.map(() => [100, 60, 30, 20][k]), { stack }))
      default:
        return series(q.refId, text, mapped, panel.kind === 'timeseries' || panel.kind === 'state-timeline' || panel.kind === 'status-history', shape)
    }
  })
}

const line = (i: number, message: string, labels: Record<string, string>) => ({
  ts: new Date(FROM_MS + i * 60_000).toISOString(), ts_ns: String((FROM_MS + i * 60_000) * 1e6), line: message, message, labels, pod: 'web-a', namespace: 'shop', container: 'app',
})

const LOGS = [
  line(1, 'INFO server started on :8080', { pod: 'web-a', namespace: 'shop' }),
  line(2, 'request handled in 12ms', { pod: 'web-a', namespace: 'shop', level: 'info' }),
  line(3, '{"level":"warn","msg":"slow query","ms":812,"nested":{"ok":false}}', { pod: 'web-b', namespace: 'shop' }),
  line(4, 'ERROR failed to connect: dial tcp: timeout', { pod: 'web-b', namespace: 'shop', detected_level: 'error' }),
  line(5, 'DEBUG cache miss key=abc', { pod: 'web-a', namespace: 'shop' }),
  line(6, 'request handled in 12ms', { pod: 'web-a', namespace: 'shop', level: 'info' }),
  line(7, '\u001b[31mFATAL\u001b[0m out of memory', { pod: 'canary-c', namespace: 'shop', level: 'fatal' }),
  line(8, 'http://example.com/trace traceID=4bf92f3577b34da6a3ce929d0e0e4736', { pod: 'canary-c', namespace: 'shop' }),
]

// a read with sources as the screen holds it: the level the store's labels name, the line's stream labels (one object
// for a stream) and its other fields
const STREAM_A = { app: 'web', namespace: 'shop', pod: 'web-a', level: 'info' }
const STREAM_B = { app: 'web', namespace: 'shop', pod: 'web-b' }
const labelled = (i: number, message: string, pod: string, more: Record<string, unknown>) => ({
  ts: new Date(FROM_MS + i * 60_000).toISOString(), line: message, pod, namespace: 'shop', container: 'app', streamLabels: pod === 'web-a' ? STREAM_A : STREAM_B, ...more,
})
const LABELLED = [
  labelled(1, 'server started', 'web-a', { level: 'info', fields: { code: '200' } }),
  labelled(2, '2026-01-15T00:02:00Z cache miss', 'web-a', { level: 'debug' }),
  labelled(3, '2026-01-15T00:03:00Z cache miss', 'web-a', { level: 'debug' }),
  labelled(4, 'span opened', 'web-b', { level: 'trace', fields: { code: '204', trace_id: 'abc' } }),
  labelled(5, 'disk gone', 'web-b', { level: 'critical', fields: { code: '500' } }),
  labelled(6, '{"msg":"slow query","ms":812}', 'web-b', { level: '4' }),
  labelled(7, 'ERROR in the text only', 'web-b', {}),
  labelled(8, 'nothing to read', 'web-a', { level: 'whatever' }),
]

const span = (i: number, name: string, service: string, parent?: number, error?: boolean) => ({
  spanId: `s${i}`, ...(parent === undefined ? {} : { parentSpanId: `s${parent}` }), name, service, namespace: 'shop', pod: `${service}-0`,
  start: new Date(FROM_MS + i * 5).toISOString(), durationMs: 100 - i * 20, ...(error ? { error: true } : {}),
})
const TRACE = { traceId: '4bf92f3577b34da6a3ce929d0e0e4736', spans: [span(0, 'GET /orders', 'web'), span(1, 'list orders', 'api', 0), span(2, 'SELECT orders', 'db', 1, true)], total: 3, hidden: 0, errors: 1, truncated: false }

export function resultOf(panel: Panel, shape?: DataShape): PanelResult {
  return {
    frames: panel.kind === 'logs' || panel.kind === 'text' || panel.kind === 'traces' ? [] : framesOf(panel, shape),
    ...(panel.kind === 'traces' ? { trace: TRACE as never } : {}),
    moreSeries: 0,
    logs: panel.kind === 'logs' ? ((shape === 'labelled' ? LABELLED : LOGS) as never) : [],
    logsTruncated: false,
  }
}

export const LIST_ANSWERS = {
  dashboards: [
    { id: '0b8f4f7e-1c2d-4e3f-8a9b-0c1d2e3f4a5b', title: 'Overview', name: 'overview', folder: 'team-a', tags: ['shop', 'kubernetes'], description: 'All of it', version: 3, updatedAt: new Date(FROM_MS).toISOString() },
    { id: '1b8f4f7e-1c2d-4e3f-8a9b-0c1d2e3f4a5b', title: 'Database', name: 'database', folder: '', tags: [], version: 1, updatedAt: new Date(FROM_MS).toISOString() },
  ],
  timeline: {
    events: [
      { time: new Date(FROM_MS + 600_000).toISOString(), timestamp: new Date(FROM_MS + 600_000).toISOString(), type: 'Warning', reason: 'BackOff', message: 'Back-off restarting failed container', namespace: 'shop', kind: 'Pod', name: 'web-a', count: 3, object: { kind: 'Pod', name: 'web-a', namespace: 'shop' } },
    ],
    rollouts: [{ time: new Date(FROM_MS + 1_200_000).toISOString(), timestamp: new Date(FROM_MS + 1_200_000).toISOString(), kind: 'Deployment', name: 'web', namespace: 'shop', revision: 4 }],
    summary: { events_shown: 1, events_matching: 1 },
  },
  issues: {
    issues: [
      { severity: 'critical', category: 'pod', kind: 'Pod', name: 'web-a', namespace: 'shop', reason: 'CrashLoopBackOff', message: 'restarting', count: 3 },
      { severity: 'warning', category: 'node', kind: 'Node', name: 'node-1', namespace: '', reason: 'MemoryPressure', message: 'memory low', count: 1 },
    ],
    summary: { critical: 1, warning: 1, info: 0, total: 2 },
    total: 2,
  },
  calls: {
    available: true, range: '1h', sources: [{ source: 'metrics', read: true }], paths: [], suspects: [], edges_total: 2,
    edges: [
      { from: { kind: 'Deployment', name: 'web', namespace: 'shop' }, to: { kind: 'Deployment', name: 'api', namespace: 'shop' }, sources: ['metrics'], requests: 1200, errors: 90, error_ratio: 0.075, p90_ms: 320 },
      { from: { kind: 'Deployment', name: 'api', namespace: 'shop' }, to: { outside: 'database', name: 'postgres' }, sources: ['metrics'], requests: 300, errors: 0, error_ratio: 0, p90_ms: 1400 },
    ],
  },
  alerts: {
    items: [{ id: 'a1', alertname: 'HighErrorRate', summary: 'errors are high', cluster: 'c1', status: 'firing', severity: 'critical', namespace: 'shop', labels: { alertname: 'HighErrorRate', severity: 'critical' }, starts_at: new Date(FROM_MS).toISOString(), acknowledged: false, done: false }],
    total: 1,
  },
}
