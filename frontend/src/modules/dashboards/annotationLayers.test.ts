import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it } from 'vitest'

import AnnotationLayerToggle from './AnnotationLayerToggle'

import { annotationStartOf, drawMarks, marksForPanel, MARKS_MAX, panelMarksMemo, ANNOTATIONS_KEY, type AnnotationKind, type AnnotationMark, type MarkColours } from './annotations'
import { handMarksWithPanels, type HandAnnotation } from './handAnnotations'

const mark = (kind: AnnotationKind, t: number, over: Partial<AnnotationMark> = {}): AnnotationMark => ({ t, kind, text: `${kind} ${t}`, ...over })
const NONE = new Set<AnnotationKind>()
const MARKS = [mark('rollout', 1), mark('warning', 2), mark('note', 3), mark('note', 4, { panel: 'cpu' }), mark('query', 5)]

describe('SP-4: what a dashboard and a panel hide by default', () => {
  it('reads the layers a dashboard starts without (`enable: false`) and the switches it hides (`hide`), and drops names that are no layer', () => {
    const at = (raw: unknown) => annotationStartOf({ ext: { [ANNOTATIONS_KEY]: raw } })
    expect(at({ enable: { query: false, bogus: false, note: false, event: true }, hide: ['warning', 'bogus'] })).toEqual({ off: ['query', 'note'], hide: ['warning'] })
    expect(annotationStartOf({ ext: {} })).toEqual({ off: [], hide: [] })
    expect(at({ enable: 'query', hide: 'warning' })).toEqual({ off: [], hide: [] })
  })

  it('reads the older `hidden` list as `enable: false`, unless `enable` says otherwise', () => {
    const at = (raw: unknown) => annotationStartOf({ ext: { [ANNOTATIONS_KEY]: raw } })
    expect(at({ hidden: ['query', 'bogus', 'note'] }).off).toEqual(['query', 'note'])
    expect(at({ hidden: ['query', 'note'], enable: { note: true } }).off).toEqual(['query'])
    expect(at({ hidden: 'query' }).off).toEqual([])
  })

  it('draws no mark on a panel whose annotations are hidden', () => {
    expect(marksForPanel(MARKS, 'mem', { [ANNOTATIONS_KEY]: { hidden: true } }, NONE)).toEqual([])
  })
})

describe('SC-16: layers switched off', () => {
  it('leaves out the marks of a layer that is off, on every panel', () => {
    const got = marksForPanel(MARKS, 'mem', undefined, new Set<AnnotationKind>(['warning', 'query']))
    expect(got.map((m) => m.kind)).toEqual(['rollout', 'note'])
  })

  it('gives the same list back when nothing is left out', () => {
    const same = MARKS.filter((m) => !m.panel)
    expect(marksForPanel(same, 'mem', undefined, NONE)).toBe(same)
  })
})

describe('SC-17: marks of one panel', () => {
  it('keeps a note for another panel off this panel and on its own', () => {
    expect(marksForPanel(MARKS, 'mem', undefined, NONE).some((m) => m.panel === 'cpu')).toBe(false)
    expect(marksForPanel(MARKS, 'cpu', undefined, NONE).some((m) => m.panel === 'cpu')).toBe(true)
  })

  it('keeps the panel of a note when the dashboard reads them all', () => {
    const notes: HandAnnotation[] = [
      { id: 'a', time: '2026-12-01T01:00:00Z', text: 'all', tags: [], author_user_id: 'u', created_at: '' },
      { id: 'b', time: '2026-12-01T02:00:00Z', text: 'cpu', tags: [], author_user_id: 'u', created_at: '', panel: 'cpu' },
    ]
    const marks = handMarksWithPanels(notes, Date.parse('2026-12-01T00:00:00Z'), Date.parse('2026-12-01T12:00:00Z'))
    expect(marks.map((m) => m.panel)).toEqual([undefined, 'cpu'])
  })

  it('takes a panel list of layers to draw and a list to leave out', () => {
    expect(marksForPanel(MARKS, 'mem', { [ANNOTATIONS_KEY]: { layers: ['rollout'] } }, NONE).map((m) => m.kind)).toEqual(['rollout'])
    expect(marksForPanel(MARKS, 'mem', { [ANNOTATIONS_KEY]: { exclude: ['note', 'query'] } }, NONE).map((m) => m.kind)).toEqual(['rollout', 'warning'])
  })
})

describe('the cap of MARKS_MAX is a panel\'s, after its own filter', () => {
  const NO = new Set<AnnotationKind>()

  it("keeps the rollouts on a panel while another panel's 100 notes are newer", () => {
    const rollouts = Array.from({ length: 10 }, (_, i) => mark('rollout', 100 + i))
    const cpuNotes = Array.from({ length: MARKS_MAX }, (_, i) => mark('note', 1000 + i, { panel: 'cpu', text: `n${i}` }))
    const all = [...rollouts, ...cpuNotes].sort((a, b) => a.t - b.t)
    expect(marksForPanel(all, 'mem', undefined, NO).map((m) => m.kind)).toEqual(rollouts.map(() => 'rollout'))
    const cpu = marksForPanel(all, 'cpu', undefined, NO)
    expect(cpu).toHaveLength(MARKS_MAX)
    expect(cpu[cpu.length - 1].text).toBe(`n${MARKS_MAX - 1}`)
  })

  it('gives the older notes back when the layer that pushed them out is switched off', () => {
    const notes = Array.from({ length: 5 }, (_, i) => mark('note', 100 + i))
    const events = Array.from({ length: MARKS_MAX + 20 }, (_, i) => mark('event', 1000 + i))
    const all = [...notes, ...events].sort((a, b) => a.t - b.t)
    expect(marksForPanel(all, 'mem', undefined, NO).some((m) => m.kind === 'note')).toBe(false)
    const without = marksForPanel(all, 'mem', undefined, new Set<AnnotationKind>(['event']))
    expect(without.map((m) => m.kind)).toEqual(notes.map(() => 'note'))
  })

  it('cuts to the newest MARKS_MAX of a panel', () => {
    const many = Array.from({ length: MARKS_MAX + 5 }, (_, i) => mark('event', i))
    const got = marksForPanel(many, 'mem', undefined, NO)
    expect(got).toHaveLength(MARKS_MAX)
    expect(got[0].t).toBe(5)
  })
})

describe('the marks of each panel are the same lists while the inputs are the same', () => {
  const panels = { cpu: { kind: 'timeseries', ext: { [ANNOTATIONS_KEY]: { exclude: ['note'] } } }, mem: { kind: 'timeseries' }, big: { kind: 'stat' } }

  it('gives the same object for the same marks, panels and layers, and none for a panel that is no time series', () => {
    const memo = panelMarksMemo()
    const off = new Set<AnnotationKind>(['query'])
    const first = memo(MARKS, panels, off)
    expect(Object.keys(first)).toEqual(['cpu', 'mem'])
    expect(first.cpu.some((m) => m.kind === 'note')).toBe(false)
    expect(memo(MARKS, panels, off)).toBe(first)
    expect(memo(MARKS, panels, off).cpu).toBe(first.cpu)
  })

  it('makes new lists when the marks, the panels or the layers switched off change', () => {
    const memo = panelMarksMemo()
    const off = new Set<AnnotationKind>()
    const first = memo(MARKS, panels, off)
    expect(memo([...MARKS], panels, off)).not.toBe(first)
    expect(memo(MARKS, { ...panels }, off)).not.toBe(first)
    expect(memo(MARKS, panels, new Set<AnnotationKind>(['note']))).not.toBe(first)
  })
})

describe('the layer switches', () => {
  it('leaves out the switch of a layer the dashboard hides, and of a layer with no marks', () => {
    const html = renderToStaticMarkup(createElement(AnnotationLayerToggle, { marks: MARKS, hide: ['warning'], off: NONE, toggle: () => undefined }))
    expect(html).toContain('dashboards.annotations.layers.rollout')
    expect(html).not.toContain('dashboards.annotations.layers.warning')
    expect(html).not.toContain('dashboards.annotations.layers.event')
  })
})

describe('SC-18: a range mark is a band', () => {
  const colours: MarkColours = { rollout: 'r', warning: 'w', event: 'e', query: 'q', note: 'n' }
  const run = (marks: AnnotationMark[], pos: (t: number) => number) => {
    const fills: number[][] = []
    const strokes: string[] = []
    const ctx = {
      save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, setLineDash() {}, moveTo() {}, lineTo() {}, stroke() {},
      fillRect: (...a: number[]) => { fills.push(a) },
      set lineWidth(_v: number) {}, set globalAlpha(_v: number) {}, set fillStyle(_v: string) {},
      set strokeStyle(v: string) { strokes.push(v) },
    } as unknown as CanvasRenderingContext2D
    drawMarks({ ctx, bbox: { left: 0, top: 0, width: 100, height: 50 }, valToPos: (v: number) => pos(v) }, marks, colours, 1)
    return { fills, strokes }
  }

  it('fills a band from the start to the end of a range mark, kept inside the plot', () => {
    const { fills, strokes } = run([mark('note', 10, { tEnd: 30 })], (t) => t * 2)
    expect(fills).toEqual([[20, 0, 40, 50]])
    expect(strokes).toEqual(['n'])
    expect(run([mark('note', 10, { tEnd: 90 })], (t) => t * 2).fills).toEqual([[20, 0, 80, 50]])
  })

  it('fills nothing for a mark with no end, or an end that is not after its start', () => {
    expect(run([mark('note', 10)], (t) => t).fills).toEqual([])
    expect(run([mark('note', 10, { tEnd: 10 })], (t) => t).fills).toEqual([])
  })

  it('draws the band of a range that began before the plot', () => {
    const { fills } = run([mark('note', -20, { tEnd: 30 })], (t) => t)
    expect(fills).toEqual([[0, 0, 30, 50]])
  })
})
