import { describe, expect, it } from 'vitest'

import type { LogSearchLine } from '@/services/api/types'
import type { AnnotationMark } from '../annotations'
import type { LogPattern } from '../logview/patterns'
import { HEAVY_MS, HEAVY_POINTS } from '../readCost'
import type { TraceSpan } from '../traces/traceModel'
import { diffTraces } from '../traces/diff/traceDiff'
import { NOTE_MAX_JSON, SERVER_NOTE_MAX, fitNote } from './noteRequest'
import { annotationNote, costNote, explainMoreNote, logLineNote, patternsNote, recordingNote, traceDiffNote, MARKS_TOLD, PATTERNS_TOLD, RULE_EXPR_MAX } from './notes'

// What each one-button AI help sends: names, counts and numbers the screen worked out, small enough for one request.

const sp = (spanId: string, name: string, service: string, parentSpanId: string | undefined, startMs: number, durationMs: number): TraceSpan =>
  ({ spanId, parentSpanId, name, service, start: new Date(1_700_000_000_000 + startMs).toISOString(), durationMs })

describe('2-4 · 8-9: the query explained', () => {
  it('holds the query, the steps with their parameters and groupings, and the operators\' warnings', () => {
    const note = explainMoreNote({
      query: 'sum by (pod) (rate(http_requests_total[5m]))',
      steps: [{ key: 'metric', params: { metric: 'http_requests_total' } }, { key: 'sum', params: {}, group: { key: 'by', labels: 'pod' } }],
      metricKind: 'counter', warnings: ['secondRange'],
    })
    expect(note).toEqual({
      query: 'sum by (pod) (rate(http_requests_total[5m]))',
      steps: [{ step: 'metric', metric: 'http_requests_total' }, { step: 'sum', by: 'pod' }],
      metric_kind: 'counter', warnings: ['secondRange'],
    })
  })
})

describe('4-10 · 9-5 · 9-25: one log line', () => {
  it('holds the line, its level, time, source and the fields the screen shows, each cut', () => {
    const line: LogSearchLine = { ts: '2026-12-17T10:00:00Z', namespace: 'web', pod: 'api-1', container: 'app', line: 'x'.repeat(3000), service: 'api' }
    const note = logLineNote(line, 'error', [{ name: 'user', value: 'v'.repeat(500) }])
    expect((note.line as string).length).toBe(1200)
    expect(note).toMatchObject({ level: 'error', time: line.ts, source: { namespace: 'web', pod: 'api-1', container: 'app', service: 'api' } })
    expect(((note.fields as { value: string }[])[0]).value).toHaveLength(200)
  })
})

describe('9-6: the patterns', () => {
  it('lists the most frequent first with each one\'s share, at most PATTERNS_TOLD, and says the answer was cut', () => {
    const patterns: LogPattern[] = Array.from({ length: 40 }, (_, i) => ({ pattern: `p${i} <_>`, count: i + 1, first: '2026-12-17T09:00:00Z', last: '2026-12-17T10:00:00Z', ...(i === 39 ? { level: 'error' } : {}) }))
    const note = patternsNote(patterns, { start: 'a', end: 'b' }, true)
    const told = note.patterns as { pattern: string; count: number; share_percent: number; level?: string }[]
    expect(told).toHaveLength(PATTERNS_TOLD)
    expect(told[0]).toMatchObject({ pattern: 'p39 <_>', count: 40, level: 'error', share_percent: 4.9 })
    expect(note).toMatchObject({ patterns_total: 40, lines_counted: 820, cut: true })
    expect(patternsNote([], { start: 'a', end: 'b' }, false)).toMatchObject({ patterns: [], lines_counted: 0 })
  })
})

describe('9-13: two traces', () => {
  it('holds the totals of both, the counts only one has and the rows that changed most, never a span id or attribute', () => {
    const a = { spans: [sp('1', 'GET /x', 'web', undefined, 0, 100), sp('2', 'query', 'db', '1', 10, 40), sp('3', 'cache', 'redis', '1', 60, 5)] }
    const b = { spans: [sp('9', 'GET /x', 'web', undefined, 0, 220), sp('8', 'query', 'db', '9', 10, 160), sp('7', 'render', 'web', '9', 180, 20)] }
    const note = traceDiffNote(diffTraces(a, b))
    expect(note).toMatchObject({ only_a: 1, only_b: 1, changed_rows: 4, a: { spans: 3, duration_ms: 100 }, b: { spans: 3, services: ['db', 'web'] } })
    expect((note.rows as { service: string; name: string; state: string }[])[0]).toMatchObject({ service: 'web', name: 'GET /x', state: 'slower', delta_ms: 120 })
    expect(JSON.stringify(note)).not.toMatch(/"(spanId|1|9)"/)
  })
})

describe('10-1: the marks of the time axis', () => {
  it('holds the marks inside the range in time order, each with its kind and a cut text, at most MARKS_TOLD', () => {
    const base = Date.UTC(2026, 11, 17, 10, 0, 0) / 1000
    const marks: AnnotationMark[] = [
      { t: base + 60, kind: 'event', text: 'Back-off restarting failed container' },
      { t: base - 3 * 86400, kind: 'rollout', text: 'outside the range' },
      ...Array.from({ length: 40 }, (_, i) => ({ t: base + 120 + i, kind: 'rollout' as const, text: `deploy ${i} ${'x'.repeat(300)}` })),
    ]
    const note = annotationNote(marks, { fromMs: base * 1000, toMs: (base + 3600) * 1000 })
    const told = note.marks as { time: string; kind: string; text: string }[]
    expect(note.marks_total).toBe(41)
    expect(told).toHaveLength(MARKS_TOLD)
    expect(told[0]).toEqual({ time: '2026-12-17T10:01:00.000Z', kind: 'event', text: 'Back-off restarting failed container' })
    expect(told[1].text).toHaveLength(160)
    expect(JSON.stringify(note)).not.toContain('outside the range')
  })
})

describe('2-11 · 5-8: the cost of a read', () => {
  it('holds the measured numbers and the limits the console calls heavy, and what it is not given it leaves out', () => {
    const note = costNote({ cost: { refId: 'A', ms: 3200, points: 90_000, series: 300, samples: 1_200_000, askedPoints: 100, wholePoints: 300 }, expr: 'sum(rate(x[5m]))', stepSeconds: 15, rangeSeconds: 21600, minStep: '15s' })
    expect(note).toMatchObject({ took_ms: 3200, points: 90_000, series: 300, samples_read: 1_200_000, points_asked: 100, points_whole: 300, step_seconds: 15, range_seconds: 21600, min_step: '15s', heavy_after_ms: HEAVY_MS, heavy_after_points: HEAVY_POINTS })
    const bare = costNote({ expr: 'up', maxDataPoints: 1000 })
    expect(bare).toEqual({ query: 'up', max_data_points: 1000, heavy_after_ms: HEAVY_MS, heavy_after_points: HEAVY_POINTS })
  })
})

describe('8-5: the recording rule', () => {
  it('holds the query once, and the name, group, interval and namespace the screen gives, not the file it drafts too', () => {
    const note = recordingNote('sum by (pod) (rate(container_cpu_usage_seconds_total[5m]))')
    expect(note).toMatchObject({ query: 'sum by (pod) (rate(container_cpu_usage_seconds_total[5m]))', rule_name: 'pod:container_cpu_usage_seconds_total:sum_rate', group: 'kubeast.recording', interval: '1m', namespace: 'monitoring' })
    expect(note).not.toHaveProperty('screen_draft')
  })

  it('stays inside the request for a query of 6 000 characters (the pods of a namespace written into a matcher)', () => {
    const expr = `sum(rate(x{pod=~"${Array.from({ length: 300 }, (_, i) => `web-${i}-abcdefghij`).join('|')}"}[5m]))`
    expect(expr.length).toBeGreaterThan(5000)
    const note = recordingNote(expr)
    expect(JSON.stringify(fitNote(note)).length).toBeLessThanOrEqual(NOTE_MAX_JSON)
    expect(JSON.stringify(note).length).toBeLessThanOrEqual(SERVER_NOTE_MAX)
    expect((note.query as string).length).toBe(RULE_EXPR_MAX)
  })
})

describe('every note fits one request', () => {
  it('the largest of each, cut by fitNote, is under the limit', () => {
    const big = patternsNote(Array.from({ length: 200 }, (_, i) => ({ pattern: 'p'.repeat(240) + i, count: 1, first: 'a', last: 'b' })), { start: 'a', end: 'b' }, false)
    expect(JSON.stringify(fitNote(big)).length).toBeLessThanOrEqual(NOTE_MAX_JSON)
  })
})
