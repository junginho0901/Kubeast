import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18next from 'i18next'
import { I18nextProvider, initReactI18next } from 'react-i18next'
import { beforeAll, describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import { addDashboardsStrings } from './strings'
import NotesBar from './NotesBar'
import { marksForPanel, type AnnotationKind } from './annotations'
import { handMarksWithPanels, HAND_MARKS_MAX, isoOfLocalInput, localInputValue, noteProblem, type HandAnnotation, type HandAnnotationList } from './handAnnotations'

const note = (id: string, time: string, over: Partial<HandAnnotation> = {}): HandAnnotation =>
  ({ id, time, text: `note ${id}`, tags: [], author_user_id: 'u1', created_at: time, ...over })

describe('handMarksWithPanels', () => {
  const from = Date.parse('2026-12-01T00:00:00Z')
  const to = Date.parse('2026-12-01T12:00:00Z')

  it('keeps the notes that overlap the range, oldest first, as marks of kind note', () => {
    const marks = handMarksWithPanels([
      note('late', '2026-12-01T11:00:00Z'),
      note('before', '2026-11-30T23:00:00Z'),
      note('early', '2026-12-01T01:00:00Z'),
      note('after', '2026-12-01T13:00:00Z'),
    ], from, to)
    expect(marks.map((m) => m.text)).toEqual(['note early', 'note late'])
    expect(marks[0]).toEqual({ t: Date.parse('2026-12-01T01:00:00Z') / 1000, kind: 'note', text: 'note early' })
  })

  it('keeps a note that starts before the range and ends inside it, with its end', () => {
    const marks = handMarksWithPanels([note('span', '2026-11-30T20:00:00Z', { time_end: '2026-12-01T02:00:00Z' })], from, to)
    expect(marks).toHaveLength(1)
    expect(marks[0].tEnd).toBe(Date.parse('2026-12-01T02:00:00Z') / 1000)
  })

  it("draws a panel's note on that panel's chart only", () => {
    const marks = handMarksWithPanels([note('all', '2026-12-01T01:00:00Z'), note('cpu', '2026-12-01T02:00:00Z', { panel: 'cpu' })], from, to)
    const off = new Set<AnnotationKind>()
    expect(marksForPanel(marks, 'cpu', undefined, off).map((m) => m.text)).toEqual(['note all', 'note cpu'])
    expect(marksForPanel(marks, 'mem', undefined, off).map((m) => m.text)).toEqual(['note all'])
  })

  it('keeps the newest HAND_MARKS_MAX and skips what is not a time', () => {
    const many = Array.from({ length: HAND_MARKS_MAX + 20 }, (_, i) => note(String(i), new Date(from + i * 1000).toISOString()))
    const marks = handMarksWithPanels([...many, note('bad', 'not a time')], from, to)
    expect(marks).toHaveLength(HAND_MARKS_MAX)
    expect(marks[HAND_MARKS_MAX - 1].text).toBe(`note ${HAND_MARKS_MAX + 19}`)
    expect(handMarksWithPanels(undefined, from, to)).toEqual([])
  })
})

describe('a note a person adds', () => {
  it('needs a text of 1 to 500 characters and a time', () => {
    expect(noteProblem('deploy', '2026-12-01T10:00:00Z')).toBeNull()
    expect(noteProblem('   ', '2026-12-01T10:00:00Z')).toBe('text')
    expect(noteProblem('가'.repeat(500), '2026-12-01T10:00:00Z')).toBeNull()
    expect(noteProblem('가'.repeat(501), '2026-12-01T10:00:00Z')).toBe('text')
    expect(noteProblem('deploy', '')).toBe('time')
  })

  it('takes an end time that is not before the time, or none', () => {
    expect(noteProblem('deploy', '2026-12-01T10:00:00Z', '')).toBeNull()
    expect(noteProblem('deploy', '2026-12-01T10:00:00Z', '2026-12-01T11:00:00Z')).toBeNull()
    expect(noteProblem('deploy', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z')).toBeNull()
    expect(noteProblem('deploy', '2026-12-01T10:00:00Z', '2026-12-01T09:59:00Z')).toBe('timeEnd')
    expect(noteProblem('deploy', '2026-12-01T10:00:00Z', 'not a time')).toBe('timeEnd')
  })

  it('takes a start from the year 2000 to 2099 only', () => {
    expect(noteProblem('deploy', '2000-01-01T00:00:00Z')).toBeNull()
    expect(noteProblem('deploy', '1999-12-31T23:59:59Z')).toBe('time')
    expect(noteProblem('deploy', '2099-12-31T23:59:59Z')).toBeNull()
    expect(noteProblem('deploy', '2100-01-01T00:00:00Z')).toBe('time')
  })

  it('holds the end to the limits the service holds: 366 days after the start, before the year 2100', () => {
    expect(noteProblem('deploy', '2026-01-01T00:00:00Z', '2027-01-02T00:00:00Z')).toBeNull()
    expect(noteProblem('deploy', '2026-01-01T00:00:00Z', '2027-01-02T00:00:01Z')).toBe('timeEnd')
    expect(noteProblem('deploy', '2099-12-31T00:00:00Z', '2099-12-31T23:59:59Z')).toBeNull()
    expect(noteProblem('deploy', '2099-12-31T00:00:00Z', '2100-01-01T00:00:00Z')).toBe('timeEnd')
  })

  it('takes the time from a local input and writes it as an instant', () => {
    const ms = Date.parse('2026-12-01T10:30:00Z')
    expect(Date.parse(isoOfLocalInput(localInputValue(ms)))).toBe(ms)
    expect(isoOfLocalInput('')).toBe('')
  })
})

describe('the notes bar', () => {
  const i18n = i18next.createInstance()
  beforeAll(async () => {
    await i18n.use(initReactI18next).init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
    addDashboardsStrings(i18n)
  })
  const ID = '00000000-0000-4000-8000-000000000007'
  const FROM = Date.parse('2026-12-01T00:00:00Z')
  const TO = Date.parse('2026-12-01T12:00:00Z')

  function draw(list: HandAnnotationList | undefined, mayWrite: boolean): string {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    if (list) qc.setQueryData(['dashboards', 'notes', ID, FROM, TO], list)
    return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc },
      createElement(I18nextProvider, { i18n }, createElement(NotesBar, { dashboardId: ID, fromMs: FROM, toMs: TO, mayWrite, defaultOpen: true }))))
  }

  it('draws nothing before the notes are read', () => {
    expect(draw(undefined, true)).toBe('')
  })

  it('draws nothing for a person who cannot add a note when there is none', () => {
    expect(draw({ annotations: [], more: false }, false)).toBe('')
  })

  it('draws the form to a person who may change the dashboard even with no note', () => {
    const html = draw({ annotations: [], more: false }, true)
    expect(html).toContain('data-testid="dashboard-note-form"')
    expect(html).toContain('No notes in this time range')
    expect(html).toContain('data-testid="dashboard-note-end"')
    expect(html).toContain('Until (optional)')
    expect(html).not.toContain('dashboard-note-remove')
  })

  it('lists the notes and gives a reader no form and no remove button', () => {
    const html = draw({ annotations: [note('a', '2026-12-01T01:00:00Z', { text: 'rolled web' })], more: true }, false)
    expect(html).toContain('rolled web')
    expect(html).toContain('1 note in this time range')
    expect(html).toContain('More notes are left out')
    expect(html).not.toContain('dashboard-note-form')
    expect(html).not.toContain('dashboard-note-remove')
  })

  it('gives a writer a remove button for each note', () => {
    const html = draw({ annotations: [note('a', '2026-12-01T01:00:00Z'), note('b', '2026-12-01T02:00:00Z')], more: false }, true)
    expect(html.match(/data-testid="dashboard-note-remove"/g)).toHaveLength(2)
    expect(html).toContain('2 notes in this time range')
  })
})
