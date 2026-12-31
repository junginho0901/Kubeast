// A dashboard's hand-written annotations: a note a person leaves on the time axis, kept by dashboards-service
// (/api/v1/dashboards/{id}/annotations) and seen by everyone who reads the dashboard. The calls are the person's; an
// add and a remove each leave an audit row. The marks a time series panel draws are `HandMark`s, of the same shape as
// the rollout and event marks (a time in seconds, a kind, a text), with `kind` 'note'.

import { client } from '@/services/api/client'
import { parseTypedTime } from '@/utils/time'
import { formatTime, instantOfText, isViewerZone } from './zoneTime'

export interface HandAnnotation {
  id: string
  panel?: string
  time: string
  time_end?: string
  text: string
  tags: string[]
  author_user_id: string
  created_at: string
  // who changed the note last and when: left out for one nobody changed
  updated_by_user_id?: string
  updated_at?: string
}

export interface HandAnnotationList {
  annotations: HandAnnotation[]
  more: boolean
}

export interface HandAnnotationBody {
  time: string
  time_end?: string
  text: string
  tags?: string[]
  panel?: string
}

/** The limits dashboards-service holds (internal/store/annotations.go). */
export const NOTE_MAX_CHARS = 500
export const NOTE_MAX_TAGS = 5
export const NOTE_MAX_TAG_CHARS = 30
export const NOTE_MAX_SPAN_MS = 366 * 24 * 3_600_000
export const NOTE_EARLIEST_MS = Date.UTC(2000, 0, 1)
export const NOTE_LATEST_MS = Date.UTC(2100, 0, 1)

const base = (id: string) => `/dashboards/${encodeURIComponent(id)}/annotations`

/** The range a read of notes covers: whole minutes, so the page's clock ticking does not ask again each second. */
export function notesRange(fromMs: number, toMs: number): { from: number; to: number } {
  return { from: Math.floor(fromMs / 60_000) * 60_000, to: Math.ceil(toMs / 60_000) * 60_000 }
}

/** The query key of a dashboard's notes in a range; the notes bar and the marks on the panels read through the same one, so they are one read. */
export const notesKey = (dashboardId: string, from: number, to: number) => ['dashboards', 'notes', dashboardId, from, to]

export const handAnnotationsApi = {
  list: async (id: string, fromMs: number, toMs: number, signal?: AbortSignal): Promise<HandAnnotationList> =>
    (await client.get(base(id), { params: { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() }, signal })).data,
  // POST: a dashboard.annotation.create row
  create: async (id: string, body: HandAnnotationBody): Promise<HandAnnotation> => (await client.post(base(id), body)).data,
  // PUT: a dashboard.annotation.update row
  update: async (id: string, annotationId: string, body: HandAnnotationBody): Promise<HandAnnotation> =>
    (await client.put(`${base(id)}/${encodeURIComponent(annotationId)}`, body)).data,
  // DELETE: a dashboard.annotation.delete row
  remove: async (id: string, annotationId: string): Promise<void> => {
    await client.delete(`${base(id)}/${encodeURIComponent(annotationId)}`)
  },
}

/** The mark of a note on a time series panel: the same fields as the timeline's marks, and the end of a range note. */
export interface HandMark {
  // seconds since 1970
  t: number
  // seconds since 1970, for a note that spans a range
  tEnd?: number
  kind: 'note'
  text: string
  // the one panel the note is for; none is for every panel
  panel?: string
}

/** The most marks a dashboard draws from notes. */
export const HAND_MARKS_MAX = 100

/**
 * The marks of every note that overlaps the range, each keeping the panel it was made for, so the one read of the dashboard
 * serves all its panels and each panel keeps its own (`marksForPanel`). Oldest first, at most HAND_MARKS_MAX (the newest kept).
 */
export function handMarksWithPanels(notes: readonly HandAnnotation[] | undefined, fromMs: number, toMs: number): HandMark[] {
  if (!notes) return []
  const marks: HandMark[] = []
  for (const n of notes) {
    const at = Date.parse(n.time)
    const end = n.time_end ? Date.parse(n.time_end) : at
    if (!Number.isFinite(at) || !Number.isFinite(end) || end < fromMs || at > toMs) continue
    marks.push({ t: at / 1000, ...(n.time_end ? { tEnd: end / 1000 } : {}), kind: 'note', text: n.text, ...(n.panel ? { panel: n.panel } : {}) })
  }
  marks.sort((a, b) => a.t - b.t)
  return marks.length > HAND_MARKS_MAX ? marks.slice(marks.length - HAND_MARKS_MAX) : marks
}

/** What a person may add: a note of a text and a time, and an end time that is not before the time (none is a note at one time). The reason a note is not valid, or null. */
export function noteProblem(text: string, time: string, timeEnd = ''): 'text' | 'time' | 'timeEnd' | null {
  const trimmed = text.trim()
  if (trimmed === '' || [...trimmed].length > NOTE_MAX_CHARS) return 'text'
  // the years the service takes: 2000 to 2099
  if (!(Date.parse(time) >= NOTE_EARLIEST_MS && Date.parse(time) < NOTE_LATEST_MS)) return 'time'
  if (timeEnd !== '') {
    const start = Date.parse(time)
    const end = Date.parse(timeEnd)
    // the limits dashboards-service holds: not before the start, at most 366 days after it, before the year 2100
    if (!(end >= start) || end - start > NOTE_MAX_SPAN_MS || end >= NOTE_LATEST_MS) return 'timeEnd'
  }
  return null
}

/** The text a time field holds (`YYYY-MM-DD HH:mm`, the zone's clock: the viewer's own without one) for a moment. */
export function localInputValue(ms: number, zone = ''): string {
  if (!isViewerZone(zone)) return formatTime(ms, zone).slice(0, 16)
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** The moment a typed time names, as the instant the API takes; '' when it names none. */
export function isoOfLocalInput(value: string, zone = ''): string {
  // the minute, as the field's form is: a time the zone's clocks skip names none, and of a doubled one the earlier
  if (/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d$/.test(value.trim())) {
    const at = instantOfText(value, zone)
    return at === null ? '' : new Date(at).toISOString()
  }
  return isViewerZone(zone) ? parseTypedTime(value, true)?.toISOString() ?? '' : ''
}
