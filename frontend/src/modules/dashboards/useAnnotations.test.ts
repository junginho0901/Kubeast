import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import { client } from '@/services/api/client'
import { queryApi } from './api'
import { drawMarks, type AnnotationMark, type MarkColours } from './annotations'
import { notesKey, notesRange, type HandAnnotation, type HandAnnotationList } from './handAnnotations'
import { marksLive, refreshedOnPress } from './timeRange'
import { queryStepFor, useAnnotations } from './useAnnotations'

vi.mock('@/services/api/client', async (original) => ({ ...(await original<object>()), client: { get: vi.fn() } }))

const ID = '00000000-0000-4000-8000-000000000007'
const FROM = Date.parse('2026-12-01T00:00:00Z')
const TO = Date.parse('2026-12-01T12:00:00Z')
const NOW = Date.parse('2026-12-01T13:00:00Z')

const note = (id: string, time: string, over: Partial<HandAnnotation> = {}): HandAnnotation =>
  ({ id, time, text: `note ${id}`, tags: [], author_user_id: 'u1', created_at: time, ...over })

function marksOn(list: HandAnnotationList | undefined, on: boolean, dashboardId = ID): AnnotationMark[] {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { from, to } = notesRange(FROM, TO)
  if (list) qc.setQueryData(notesKey(ID, from, to), list)
  let got: AnnotationMark[] = []
  const Probe = () => {
    got = useAnnotations(null, on, FROM, TO, NOW, 'c1', dashboardId).marks
    return null
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(Probe)))
  return got
}

describe('the marks of a dashboard with hand-written notes', () => {
  it('draws a note as a mark of kind note with no annotation setting on the dashboard', () => {
    const marks = marksOn({ annotations: [note('a', '2026-12-01T06:00:00Z')], more: false }, true)
    expect(marks).toHaveLength(1)
    expect(marks[0]).toMatchObject({ kind: 'note', text: 'note a', t: Date.parse('2026-12-01T06:00:00Z') / 1000 })
  })

  it('draws nothing before the notes are read, or when none could be read', () => {
    expect(marksOn(undefined, true)).toEqual([])
  })

  it('does not cut the notes and the events together: each panel cuts its own list', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { from, to } = notesRange(FROM, TO)
    qc.setQueryData(notesKey(ID, from, to), { annotations: Array.from({ length: 100 }, (_, i) => note(`n${i}`, new Date(FROM + (i + 1) * 60_000).toISOString())), more: false })
    const events = Array.from({ length: 100 }, (_, i) => { const ts = new Date(FROM + 3_600_000 + i * 60_000).toISOString(); return { timestamp: ts, last_seen: ts, type: 'Normal', reason: `R${i}`, involved_object: { kind: 'Pod', name: 'p', namespace: 'a' } } })
    qc.setQueryData(['dashboards', 'annotations', '', 13, ''], { events, rollout_history: [], summary: {} })
    let got: AnnotationMark[] = []
    const Probe = () => {
      got = useAnnotations({ rollouts: false, events: 'all', namespace: '', queries: [] }, true, FROM, TO, NOW, 'c1', ID).marks
      return null
    }
    renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(Probe)))
    expect(got.filter((m) => m.kind === 'note')).toHaveLength(100)
    expect(got.filter((m) => m.kind === 'event')).toHaveLength(100)
  })

  it('draws nothing while the marks are off (editing, another cluster, no time series)', () => {
    expect(marksOn({ annotations: [note('a', '2026-12-01T06:00:00Z')], more: false }, false)).toEqual([])
  })

  it('reads no notes for a dashboard that has no id', () => {
    expect(marksOn({ annotations: [note('a', '2026-12-01T06:00:00Z')], more: false }, true, '')).toEqual([])
  })

  it('leaves out a note outside the range', () => {
    expect(marksOn({ annotations: [note('a', '2026-11-30T06:00:00Z')], more: false }, true)).toEqual([])
  })
})

describe('reading again', () => {
  const every = (live: boolean): unknown[] => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const Probe = () => {
      useAnnotations({ rollouts: true, events: 'all', namespace: '', queries: ['up == 0'] }, true, FROM, TO, NOW, 'c1', ID, live)
      return null
    }
    renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(Probe)))
    return qc.getQueryCache().findAll().map((q) => (q.options as { refetchInterval?: unknown }).refetchInterval)
  }

  it('reads the notes, the timeline and the queries every 60 s while the marks are live, and on no timer otherwise', () => {
    expect(every(true)).toEqual([60_000, 60_000, 60_000])
    expect(every(false)).toEqual([false, false, false])
  })

  it('asks a failed read once more only when no timer will, and asks the queries on the step', async () => {
    const queries = (live: boolean) => {
      const qc = new QueryClient()
      const Probe = () => {
        useAnnotations({ rollouts: true, events: 'all', namespace: '', queries: ['up == 0'] }, true, FROM + 1_000, TO + 1_000, NOW, 'c1', ID, live)
        return null
      }
      renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(Probe)))
      return qc.getQueryCache().findAll()
    }
    expect(queries(true).map((q) => (q.options as { retry?: unknown }).retry)).toEqual([false, false, false])
    // the timeline's one more try leaves out a read that ran out of time (retryUnlessTimedOut)
    expect(queries(false).map((q) => (q.options as { retry?: unknown }).retry)).toEqual([1, expect.any(Function), 1])
    const range = vi.spyOn(queryApi, 'range').mockResolvedValue({ available: true, results: [] })
    const asked = queries(true).find((q) => q.queryKey[1] === 'annotation-queries')!
    await (asked.options as unknown as { queryFn: () => Promise<unknown> }).queryFn()
    const step = queryStepFor(FROM + 1_000, TO + 1_000)
    expect(range.mock.calls[0].slice(2, 5)).toEqual([FROM / 1000 - ((FROM / 1000) % step), TO / 1000 - ((TO / 1000) % step), step])
    range.mockRestore()
  })

  it('stops for a range rounded to a unit that has ended, not for one that still runs', () => {
    expect(marksLive(30, false, true, NOW - 3_600_000, NOW, 'now-1d/d')).toBe(false)
    expect(marksLive(30, false, true, NOW + 3_600_000, NOW, 'now/d')).toBe(true)
    expect(marksLive(30, false, true, NOW - 3_600_000, NOW, 'now-1h')).toBe(true)
  })

  it('is live only while the refresh runs and the range moves or ended under a minute ago', () => {
    expect(marksLive(30, false, true, 0, NOW)).toBe(true)
    expect(marksLive(30, false, false, NOW - 30_000, NOW)).toBe(true)
    expect(marksLive(30, false, false, NOW - 3_600_000, NOW)).toBe(false)
    expect(marksLive(0, false, true, NOW, NOW)).toBe(false)
    expect(marksLive(30, true, true, NOW, NOW)).toBe(false)
  })

  it('is read again on a press of Refresh', () => {
    for (const part of ['annotations', 'annotation-queries', 'notes', 'alert-lane']) expect(refreshedOnPress(['dashboards', part])).toBe(true)
  })
})

// The annotations say no read time, so they do not ask for a list past its time (late_ok).
describe('the timeline read of the annotations', () => {
  it.each(['', 'shop'])('does not ask with late_ok (namespace "%s")', async (namespace) => {
    const get = vi.mocked(client.get)
    get.mockReset().mockResolvedValue({ data: {} })
    const qc = new QueryClient()
    const Marks = () => {
      useAnnotations({ namespace, rollouts: true, events: 'all', queries: [] }, true, Date.now() - 3_600_000, Date.now(), Date.now())
      return null
    }
    renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(Marks)))
    const query = qc.getQueryCache().find({ queryKey: ['dashboards', 'annotations', namespace, 1, ''], exact: true })
    await (query!.options.queryFn as (context: object) => Promise<unknown>)({ signal: new AbortController().signal })
    const config = get.mock.calls[get.mock.calls.length - 1]?.[1]
    expect(config?.params).toMatchObject({ shared: true })
    expect(config?.params).not.toHaveProperty('late_ok', true)
  })
})

describe('drawing a note mark', () => {
  it('strokes it with the note colour', () => {
    const strokes: string[] = []
    const ctx = {
      save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, setLineDash() {}, moveTo() {}, lineTo() {}, stroke() {},
      lineWidth: 1,
      set strokeStyle(v: string) { strokes.push(v) },
    } as unknown as CanvasRenderingContext2D
    const colours: MarkColours = { rollout: 'r', warning: 'w', event: 'e', query: 'q', note: 'n' }
    const drawn = drawMarks({ ctx, bbox: { left: 0, top: 0, width: 100, height: 50 }, valToPos: () => 10 }, [{ t: 1, kind: 'note', text: 'x' }], colours, 1)
    expect(drawn).toBe(1)
    expect(strokes).toEqual(['n'])
  })
})
