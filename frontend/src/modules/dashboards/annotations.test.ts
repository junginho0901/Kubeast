import { describe, expect, it } from 'vitest'

import type { TimelineResult } from '@/services/api/types'
import { ANNOTATIONS_KEY, annotationConfigOf, drawMarks, hoursFor, marksOf, MARKS_MAX, queryMarksOf, readsTimeline, QUERIES_MAX, QUERY_MARKS_MAX, type AnnotationConfig } from './annotations'

const at = (min: number) => new Date(Date.UTC(2026, 11, 10, 10, min)).toISOString()
const FROM = Date.UTC(2026, 11, 10, 10, 0)
const TO = Date.UTC(2026, 11, 10, 11, 0)
const result = (over: Partial<TimelineResult> = {}): TimelineResult => ({
  events: [
    { timestamp: at(10), last_seen: at(10), type: 'Warning', reason: 'BackOff', involved_object: { kind: 'Pod', name: 'web-1', namespace: 'apps' } },
    { timestamp: at(20), last_seen: at(20), type: 'Normal', reason: 'Pulled', involved_object: { kind: 'Pod', name: 'web-2', namespace: 'apps' } },
    { timestamp: at(-30), last_seen: at(-30), type: 'Warning', reason: 'Old', involved_object: { kind: 'Pod', name: 'x', namespace: 'apps' } },
  ],
  rollout_history: [{ kind: 'ReplicaSet', name: 'web-7', namespace: 'apps', revision: 7, change_cause: null, created_at: at(5), images: ['web:1.2'], replicas: 3 }],
  summary: { total_events: 3, normal_count: 1, warning_count: 2, time_range: { start: at(0), end: at(60) } },
  ...over,
} as unknown as TimelineResult)
const cfg = (over: Partial<AnnotationConfig> = {}): AnnotationConfig => ({ rollouts: true, events: 'warning', namespace: '', queries: [], ...over })

describe('what a dashboard asks to be marked', () => {
  it('reads rollouts, events and a namespace from its ext, and asks nothing without them', () => {
    expect(annotationConfigOf({ ext: { [ANNOTATIONS_KEY]: { rollouts: true, events: 'all', namespace: 'apps' } } })).toEqual({ rollouts: true, events: 'all', namespace: 'apps', queries: [] })
    expect(annotationConfigOf({ ext: { [ANNOTATIONS_KEY]: { events: 'warning', namespace: 'Bad Name' } } })).toEqual({ rollouts: false, events: 'warning', namespace: '', queries: [] })
    expect(annotationConfigOf({})).toBeNull()
    expect(annotationConfigOf({ ext: { [ANNOTATIONS_KEY]: { rollouts: false, events: 'none' } } })).toBeNull()
    expect(annotationConfigOf({ ext: { [ANNOTATIONS_KEY]: 'yes' } })).toBeNull()
  })
})

describe('the marks of a timeline answer', () => {
  it('are the rollouts and Warning events inside the range, oldest first', () => {
    const marks = marksOf(result(), cfg(), FROM, TO)
    expect(marks.map((m) => [m.kind, m.t])).toEqual([['rollout', Date.parse(at(5)) / 1000], ['warning', Date.parse(at(10)) / 1000]])
    expect(marks[0].text).toBe('ReplicaSet apps/web-7 #7 web:1.2')
    expect(marks[1].text).toBe('BackOff Pod apps/web-1')
  })

  it('take every event when asked, and leave out what was not asked', () => {
    expect(marksOf(result(), cfg({ events: 'all' }), FROM, TO).map((m) => m.kind)).toEqual(['rollout', 'warning', 'event'])
    expect(marksOf(result(), cfg({ rollouts: false, events: 'all' }), FROM, TO).map((m) => m.kind)).toEqual(['warning', 'event'])
    expect(marksOf(result(), cfg({ events: 'none' }), FROM, TO).map((m) => m.kind)).toEqual(['rollout'])
  })

  it('hold no rollout when the server could not read the lists, and nothing without an answer', () => {
    const failed = result({ summary: { rollouts_error: 'forbidden' } as TimelineResult['summary'] })
    expect(marksOf(failed, cfg({ events: 'none' }), FROM, TO)).toEqual([])
    expect(marksOf(undefined, cfg(), FROM, TO)).toEqual([])
  })

  it('cut rollouts and events each by themselves, so many events leave the rollouts in', () => {
    const events = Array.from({ length: MARKS_MAX + 20 }, (_, i) => ({ timestamp: at(0), last_seen: new Date(FROM + 30 * 60_000 + i * 1000).toISOString(), type: 'Warning', reason: `R${i}`, involved_object: { kind: 'Pod', name: 'p', namespace: 'a' } }))
    const rollout_history = Array.from({ length: 3 }, (_, i) => ({ kind: 'ReplicaSet', name: `web-${i}`, namespace: 'a', revision: i + 1, change_cause: null, created_at: new Date(FROM + (i + 1) * 60_000).toISOString(), images: [], replicas: 1 }))
    const marks = marksOf(result({ events, rollout_history } as unknown as Partial<TimelineResult>), cfg({ events: 'all' }), FROM, TO)
    expect(marks.filter((m) => m.kind === 'rollout')).toHaveLength(3)
    expect(marks.filter((m) => m.kind === 'warning')).toHaveLength(MARKS_MAX)
    expect(marks.map((m) => m.t)).toEqual([...marks.map((m) => m.t)].sort((a, b) => a - b))
  })

  it('keep the newest MARKS_MAX', () => {
    const many = result({ events: Array.from({ length: MARKS_MAX + 20 }, (_, i) => ({ timestamp: at(0), last_seen: new Date(FROM + i * 1000).toISOString(), type: 'Warning', reason: `R${i}`, involved_object: { kind: 'Pod', name: 'p', namespace: 'a' } })) } as Partial<TimelineResult>)
    const marks = marksOf(many, cfg({ rollouts: false }), FROM, TO)
    expect(marks).toHaveLength(MARKS_MAX)
    expect(marks[marks.length - 1].text).toBe(`R${MARKS_MAX + 19} Pod a/p`)
  })
})

describe('the hours one read covers', () => {
  it('are whole hours back to the range start, at least 1 and at most 90 days', () => {
    expect(hoursFor(1_000_000, 1_000_000 + 90 * 60_000)).toBe(2)
    expect(hoursFor(5, 6)).toBe(1)
    expect(hoursFor(0, 400 * 24 * 3_600_000)).toBe(2160)
  })
})

describe('drawing the marks', () => {
  const canvas = () => {
    const calls: string[] = []
    const ctx = new Proxy({} as Record<string, unknown>, { get: (_t, k) => (typeof k === 'string' && ['save', 'beginPath', 'rect', 'clip', 'setLineDash', 'moveTo', 'lineTo', 'stroke', 'restore'].includes(k) ? (...a: unknown[]) => calls.push(`${k}(${a.join(',')})`) : undefined), set: (t, k, v) => { calls.push(`${String(k)}=${String(v)}`); t[k as string] = v; return true } })
    return { ctx: ctx as unknown as CanvasRenderingContext2D, calls }
  }
  const colours = { rollout: 'R', warning: 'W', event: 'E', query: 'Q', note: 'N' }

  it('draws a line for each mark inside the plotting area, in its kind\'s colour, and none outside', () => {
    const { ctx, calls } = canvas()
    const u = { ctx, bbox: { left: 10, top: 5, width: 100, height: 50 }, valToPos: (v: number) => v }
    const drawn = drawMarks(u, [{ t: 20, kind: 'rollout', text: 'a' }, { t: 5, kind: 'warning', text: 'b' }, { t: 60, kind: 'warning', text: 'c' }, { t: 200, kind: 'event', text: 'd' }], colours, 1)
    expect(drawn).toBe(2)
    expect(calls.filter((c) => c.startsWith('strokeStyle='))).toEqual(['strokeStyle=R', 'strokeStyle=W'])
    expect(calls).toContain('moveTo(20,5)')
    expect(calls).toContain('lineTo(60,55)')
  })

  it('draws nothing for no marks', () => {
    const { ctx, calls } = canvas()
    expect(drawMarks({ ctx, bbox: { left: 0, top: 0, width: 1, height: 1 }, valToPos: (v) => v }, [], colours, 1)).toBe(0)
    expect(calls).toEqual([])
  })
})

describe('annotation queries', () => {
  const sec = (min: number) => Date.UTC(2026, 11, 10, 10, min) / 1000
  const series = (metric: Record<string, string>, values: number[]) => ({ metric, points: values.map((v, i) => ({ t: sec(i * 5), v })) })

  it('reads at most three expressions, none with a variable in it, and asks nothing for none of the three kinds', () => {
    const ext = (queries: unknown) => ({ ext: { [ANNOTATIONS_KEY]: { queries } } })
    expect(annotationConfigOf(ext(['up == 0', ' ', 'ALERTS{alertstate="firing"}', 'a', 'b']))?.queries).toEqual(['up == 0', 'ALERTS{alertstate="firing"}', 'a'])
    expect(annotationConfigOf(ext(['rate(x{pod="$pod"}[5m]) > 0', 7]))).toBeNull()
    expect(annotationConfigOf(ext('up'))).toBeNull()
    expect(QUERIES_MAX).toBe(3)
  })

  it('reads the timeline only when rollouts or events are asked for', () => {
    expect(readsTimeline(cfg({ rollouts: false, events: 'none', queries: ['up'] }))).toBe(false)
    expect(readsTimeline(cfg({ rollouts: false, events: 'all' }))).toBe(true)
  })

  it('marks where a sample rises above 0 after one at 0 or below, never at the first sample or on a plateau', () => {
    const marks = queryMarksOf([{ expr: 'up == 0', available: true, results: [series({ __name__: 'up', job: 'web' }, [1, 0, 0, 1, 1, 0, 2])] }], FROM, TO)
    expect(marks.map((m) => m.t)).toEqual([sec(15), sec(30)])
    expect(marks[0]).toEqual({ t: sec(15), kind: 'query', text: 'up == 0 {job=web}' })
    expect(queryMarksOf([{ expr: 'x', available: true, results: [series({}, [1, 1, 1])] }], FROM, TO)).toEqual([])
  })

  it('leaves out marks outside the range and the answers a store did not give', () => {
    expect(queryMarksOf([{ expr: 'x', available: true, results: [series({}, [0, 1])] }], Date.UTC(2026, 11, 10, 10, 10), TO)).toEqual([])
    expect(queryMarksOf([{ expr: 'x', available: false, results: [series({}, [0, 1])] }], FROM, TO)).toEqual([])
  })

  it('keeps the newest of each query\'s marks up to its share, and of the dashboard\'s up to MARKS_MAX', () => {
    const many = Array.from({ length: 80 }, (_, i) => i % 2)
    const own = queryMarksOf([{ expr: 'x', available: true, results: [{ metric: {}, points: many.map((v, i) => ({ t: FROM / 1000 + i * 10, v })) }] }], FROM, TO)
    expect(own).toHaveLength(QUERY_MARKS_MAX)
    expect(own[own.length - 1].t).toBe(FROM / 1000 + 790)
    const three = queryMarksOf(['a', 'b', 'c', 'd', 'e', 'f'].map((expr) => ({ expr, available: true, results: [{ metric: {}, points: many.map((v, i) => ({ t: FROM / 1000 + i * 10, v })) }] })), FROM, TO)
    expect(three).toHaveLength(MARKS_MAX)
  })
})
