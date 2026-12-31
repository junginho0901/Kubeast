import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { ANNOTATIONS_KEY, drawMarks, grafanaMarksNear, marksForPanel, type AnnotationKind, type AnnotationMark, type MarkColours } from './annotations'
import { queryApi } from './api'
import { annotationNote, MARKS_TOLD } from './ai/notes'
import { applySettings, blankDashboard, settingsForm, settingsProblems } from './edit/draft'
import GrafanaAnnotationsList from './edit/GrafanaAnnotationsList'
import { renameUses, variableUses, type DocParts } from './edit/variableImpact'
import GrafanaAnnotationSwitches from './GrafanaAnnotationSwitches'
import {
  annotationPanel, annotationVariables, drawsGrafana, editAnnotation, grafanaAnnotationsOf, isGrafanaOwn, logMarksOf, newAnnotation, panelLeftLinesOut, panelTakes,
  planGrafanaReads, seriesMarksOf, GRAFANA_ANNOTATIONS_MAX, GRAFANA_MARKS_MAX, type AnnotationContext, type GrafanaAnnotation,
} from './grafanaAnnotations'
import type { Annotation, Panel } from './model'
import GrafanaMarkNotes from './panels/GrafanaMarkNotes'
import { BEHIND_QUERIES, dashboardQueries, limiter } from './queries'
import { grafanaReadOptions, linesOfReads, marksOfAnswer, viewOf, type GrafanaAnnotationsState } from './useGrafanaAnnotations'
import { unusedVariables } from './viewScope'

const FROM = Date.parse('2026-12-01T00:00:00Z')
const TO = FROM + 3_600_000
const SEC = FROM / 1000

const entry = (name: string, over: Partial<Annotation> = {}): Annotation => ({ name, store: 'prometheus', expr: 'changes(up[5m]) > 0', enable: true, ...over })
const read = (...list: Annotation[]): GrafanaAnnotation[] => grafanaAnnotationsOf({ annotations: list })
const one = (over: Partial<Annotation> = {}): GrafanaAnnotation => read(entry('Deploys', over))[0]
const PANELS: Record<string, Panel> = { p1: { kind: 'timeseries' }, p2: { kind: 'stat' } }
const ctx = (over: Partial<AnnotationContext> = {}): AnnotationContext => ({
  cluster: 'c1', fromMs: FROM, toMs: TO, dashboard: 'd1', range: 'now-1h|now', logStore: 'loki',
  scope: { variables: [], fromMs: FROM, toMs: TO }, ...over,
})
const on = (a: GrafanaAnnotation) => a.enable

describe('which annotations of a dashboard are read', () => {
  it('leaves out the built-in one, one of another store and one with no expression', () => {
    const got = read(entry('built-in', { ext: { builtIn: 1 } }), entry('traces', { store: 'tempo' }), entry('tags only', { expr: undefined }), entry('kept'))
    expect(got.map((a) => [a.name, a.index])).toEqual([['kept', 3]])
  })

  it('reads target.expr before the older expr, and target.interval before step', () => {
    const a = one({ expr: 'old', ext: { step: '30s', target: { expr: 'new', interval: '2m' } } })
    expect([a.expr, a.interval]).toEqual(['new', '2m'])
    expect(one({ ext: { step: '30s' } }).interval).toBe('30s')
  })

  it('asks nothing for one switched off, and asks it once it is switched on', () => {
    const list = read(entry('off', { enable: false }))
    expect(planGrafanaReads(list, on, PANELS, ctx()).reads).toHaveLength(0)
    expect(planGrafanaReads(list, () => true, PANELS, ctx()).reads).toHaveLength(1)
  })

  it('asks the first five in the saved order and names the rest; switching one off lets the next in', () => {
    const list = read(...[0, 1, 2, 3, 4, 5].map((n) => entry(`a${n}`, { expr: `m${n}` })))
    const plan = planGrafanaReads(list, on, PANELS, ctx())
    expect(plan.reads).toHaveLength(GRAFANA_ANNOTATIONS_MAX)
    expect(plan.over.map((a) => a.name)).toEqual(['a5'])
    const without = planGrafanaReads(list, (a) => a.name !== 'a0', PANELS, ctx())
    expect(without.reads.map((r) => r.annotation.name)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5'])
    expect(without.over).toEqual([])
  })

  it('asks nothing no panel draws: a filter, a panel that hides annotations, no time series', () => {
    const only = one({ ext: { filter: { ids: [2], exclude: false } } })
    const except = one({ ext: { filter: { ids: [1], exclude: true } } })
    expect(planGrafanaReads([only], on, PANELS, ctx()).reads).toHaveLength(0)
    expect(planGrafanaReads([except], on, PANELS, ctx()).reads).toHaveLength(0)
    expect(panelTakes('p2', { kind: 'timeseries' }, only)).toBe(true)
    expect(planGrafanaReads([one()], on, { p1: { kind: 'timeseries', ext: { [ANNOTATIONS_KEY]: { hidden: true } } } }, ctx()).reads).toHaveLength(0)
    expect(planGrafanaReads([one()], on, { p2: { kind: 'stat' } }, ctx()).reads).toHaveLength(0)
  })

  it('asks one whose switch is hidden, and not one that reads a value as the time', () => {
    expect(planGrafanaReads([one({ ext: { hide: true } })], on, PANELS, ctx()).reads).toHaveLength(1)
    expect(planGrafanaReads([one({ ext: { useValueForTime: true } })], on, PANELS, ctx()).reads).toHaveLength(0)
  })
})

describe('a read is a panel\'s read', () => {
  it('carries the namespaces of a limited grant and the screen it is for', () => {
    const [r] = planGrafanaReads([one()], on, PANELS, ctx({ namespaces: ['team-a'] })).reads
    expect(r.request).toMatchObject({ kind: 'prometheus', cluster: 'c1', namespaces: ['team-a'], origin: 'dashboard/timeseries' })
  })

  it('names the dashboard on a log read', () => {
    const [r] = planGrafanaReads([one({ store: 'loki', expr: '{app="shop"}' })], on, PANELS, ctx()).reads
    expect(r.request).toMatchObject({ kind: 'logs', dashboard: 'd1' })
  })

  it('is not sent where a panel\'s is not, and holds no other one back', () => {
    const list = [one({ store: 'loki', expr: '{app="shop"}' }), one()]
    const unreadable = planGrafanaReads(list, on, PANELS, ctx({ logStore: 'unreadable' }))
    expect(unreadable.skipped.map((s) => s.request.reason)).toEqual(['storeUnreadable'])
    expect(unreadable.reads.map((r) => r.request.kind)).toEqual(['prometheus'])
    expect(planGrafanaReads(list, on, PANELS, ctx({ storesOff: { logs: true } })).skipped.map((s) => s.request.reason)).toEqual(['storeOff'])
    const unchosen = ctx({ scope: { variables: [{ name: 'ns', kind: 'query', value: [], text: [], options: ['a'], unchosen: true }], fromMs: FROM, toMs: TO } })
    expect(planGrafanaReads([one({ expr: 'up{namespace="$ns"}' })], on, PANELS, unchosen).skipped.map((s) => s.request.reason)).toEqual(['variableUnchosen'])
  })

  it('waits for the cluster\'s log store, keeping its place among the five', () => {
    const list = read(entry('log', { store: 'loki', expr: '{a="b"}' }), ...[1, 2, 3, 4, 5].map((n) => entry(`m${n}`, { expr: `m${n}` })))
    const plan = planGrafanaReads(list, on, PANELS, ctx({ logStore: null }))
    expect(plan.reads).toHaveLength(4)
    expect(plan.over.map((a) => a.name)).toEqual(['m5'])
  })

  it('takes the larger of the interval written and the automatic step', () => {
    const step = (interval: string) => {
      const [r] = planGrafanaReads([one({ ext: { target: { expr: 'up', interval } } })], on, PANELS, ctx()).reads
      return r.request.kind === 'prometheus' ? r.request.step : 0
    }
    expect(step('5m')).toBe(300)
    expect(step('1s')).toBe(15)
    expect(step('$__interval')).toBe(15)
    expect(annotationPanel(one(), FROM, FROM + 24 * 3_600_000, ctx().scope).queries?.[0].minStep).toBe('360s')
  })

  it('keeps one key within a minute for an expression with $__from, and takes another the next minute', () => {
    const at = (fromMs: number) => {
      const c = ctx({ fromMs, toMs: fromMs + 3_600_000, scope: { variables: [], fromMs, toMs: fromMs + 3_600_000 } })
      const [r] = planGrafanaReads([one({ expr: 'up > $__from' })], on, PANELS, c).reads
      return JSON.stringify(grafanaReadOptions(r, c, { asking: true }).queryKey)
    }
    expect(at(FROM + 20_000)).toBe(at(FROM + 1_000))
    expect(at(FROM + 61_000)).not.toBe(at(FROM + 1_000))
  })

  it('keeps the lines of the same view while the next minute is read, and none after a failure or for another view', () => {
    const c = ctx()
    const [r] = planGrafanaReads([one()], on, PANELS, c).reads
    const view = viewOf(grafanaReadOptions(r, c, { asking: true }).queryKey)
    const before = new Map([[view, { marks: [{ t: SEC, kind: 'grafana' as const, text: 'm' }], cut: false, wholeRange: false }]])
    expect(linesOfReads([r], [{}], [view], before, FROM, TO).get(view)?.marks).toHaveLength(1)
    expect(linesOfReads([r], [{ isError: true }], [view], before, FROM, TO).size).toBe(0)
    expect(linesOfReads([r], [{}], ['another'], before, FROM, TO).size).toBe(0)
  })

  it('asks again only when its key changes, never on a timer of its own, and not while the tab is hidden', () => {
    const c = ctx()
    const [r] = planGrafanaReads([one()], on, PANELS, c).reads
    expect(grafanaReadOptions(r, c, { asking: true })).toMatchObject({ enabled: true, refetchInterval: false, staleTime: Infinity, retry: false })
    expect(grafanaReadOptions(r, c, { asking: false }).enabled).toBe(false)
  })

  it('puts both kinds of read behind the panels\' in the shared places', async () => {
    const run = vi.spyOn(dashboardQueries, 'run')
    const range = vi.spyOn(queryApi, 'range').mockResolvedValue({ available: true, results: [] })
    const logql = vi.spyOn(queryApi, 'logql').mockResolvedValue({ lines: [], truncated: false, bytes: 0 })
    const c = ctx({ dashboard: 'behind' })
    const reads = planGrafanaReads([one({ expr: 'behind_probe' }), one({ store: 'loki', expr: '{a="b"}' })], on, PANELS, c).reads
    for (const r of reads) await grafanaReadOptions(r, c, { asking: true }).queryFn({})
    expect(run.mock.calls.map((call) => call[3])).toEqual([true, true])
    run.mockRestore()
    range.mockRestore()
    logql.mockRestore()
  })

  it('lets a task put behind go only after the others, and only a few at once', async () => {
    const order: string[] = []
    const q = limiter(1)
    let free = () => {}
    const first = q.run(() => new Promise<void>((done) => { free = done }))
    const behind = q.run(async () => { order.push('behind') }, false, undefined, true)
    const panel = q.run(async () => { order.push('panel') })
    free()
    await Promise.all([first, behind, panel])
    expect(order).toEqual(['panel', 'behind'])
    const wide = limiter(6)
    for (let i = 0; i < 4; i++) void wide.run(() => new Promise<void>(() => {}), false, undefined, true)
    expect([wide.running, wide.waiting]).toEqual([BEHIND_QUERIES, 4 - BEHIND_QUERIES])
  })

  it('is drawn outside editing and embedded views, whichever cluster the console is on', () => {
    const view = { ready: true, editing: false, embedded: false }
    expect(drawsGrafana(view)).toBe(true)
    for (const not of [{ ready: false }, { editing: true }, { embedded: true }]) expect(drawsGrafana({ ...view, ...not })).toBe(false)
  })

  it('says series left out and metrics outside the namespaces', () => {
    const [r] = planGrafanaReads([one()], on, PANELS, ctx()).reads
    expect(marksOfAnswer(r, { frames: [], moreSeries: 3 }, FROM, TO).cut).toBe(true)
    expect(marksOfAnswer(r, { frames: [], moreSeries: 0 }, FROM, TO).cut).toBe(false)
    expect(marksOfAnswer(r, { frames: [], moreSeries: 0, outOfScope: ['up'] }, FROM, TO).outOfScope).toEqual(['up'])
  })

  it('reads an imported dashboard\'s own output: the built-in one is left, the interval written stands', () => {
    const stored = JSON.parse(readFileSync('../services/dashboards-service-go/internal/importer/grafana/testdata/saved-look/v2-features.stored.json', 'utf8')) as { spec: { annotations: Annotation[] } }
    const got = grafanaAnnotationsOf(stored.spec)
    expect(got.map((a) => [a.name, a.interval, a.only])).toEqual([['Rollouts', '60s', ['p2', 'p3']]])
    const [read] = planGrafanaReads(got, on, { p2: { kind: 'timeseries' } }, ctx()).reads
    expect(read.request.kind === 'prometheus' && read.request.step).toBe(60)
  })

  it('reads the newest lines of a log annotation with one request', async () => {
    const logql = vi.spyOn(queryApi, 'logql').mockResolvedValue({ lines: [], truncated: false, bytes: 0 })
    const c = ctx({ fromMs: FROM, toMs: FROM + 7 * 24 * 3_600_000 })
    const [r] = planGrafanaReads([one({ store: 'loki', expr: '{app="shop"}' })], on, PANELS, c).reads
    await grafanaReadOptions(r, c, { asking: true }).queryFn({})
    expect(logql).toHaveBeenCalledTimes(1)
    expect(logql.mock.calls[0][4]).toBe(GRAFANA_MARKS_MAX)
    expect(logql.mock.calls[0][6]).toBe('d1')
    logql.mockRestore()
  })
})

const frame = (at: number[], labels: Record<string, string> = {}) => ({ labels, times: at.map((s) => SEC + s), values: at.map(() => 0) as (number | null)[] })

describe('the lines of an answer', () => {
  it('counts every sample with a value, 0 too, and joins those no further apart than 1.5 steps', () => {
    const got = seriesMarksOf(one(), [frame([600, 660, 720, 900])], 60, FROM, TO)
    expect(got.marks.map((m) => [m.t - SEC, m.tEnd === undefined ? undefined : m.tEnd - SEC])).toEqual([[600, 720], [900, undefined]])
    expect(seriesMarksOf(one(), [{ times: [SEC + 600], values: [null] }], 60, FROM, TO).marks).toEqual([])
  })

  it('draws no band for a mark that covers the range, and says so', () => {
    const got = seriesMarksOf(one(), [frame(Array.from({ length: 61 }, (_, i) => i * 60))], 60, FROM, TO)
    expect(got.wholeRange).toBe(true)
    expect(got.marks).toHaveLength(1)
    expect(got.marks[0].tEnd).toBeUndefined()
  })

  it('draws the newest 20 of one annotation and says some were left out', () => {
    const got = seriesMarksOf(one(), [frame(Array.from({ length: 25 }, (_, i) => i * 120))], 30, FROM, TO)
    expect([got.marks.length, got.cut, got.marks[0].t - SEC]).toEqual([GRAFANA_MARKS_MAX, true, 600])
    expect(seriesMarksOf(one(), [frame([0])], 30, FROM, TO).cut).toBe(false)
  })

  it('writes the title, text and tags from the labels, as words only', () => {
    const a = one({ ext: { titleFormat: 'rollout {{deployment}}', textFormat: '{{note}}', tagKeys: 'deployment, missing' } })
    const [m] = seriesMarksOf(a, [frame([0], { deployment: 'web', note: '<img src=x onerror=alert(1)>' })], 60, FROM, TO).marks
    expect(m.note).toEqual({ name: 'Deploys', title: 'rollout web', body: '<img src=x onerror=alert(1)>', tags: ['deployment=web'] })
    expect(m.text).toBe('Deploys · rollout web · <img src=x onerror=alert(1)> · deployment=web')
    expect(seriesMarksOf(one(), [frame([0], { __name__: 'up', job: 'x' })], 60, FROM, TO).marks[0].note?.body).toBe('job=x')
  })

  it('draws one line for one log line, with the line as its words when no format says otherwise', () => {
    const line = (s: number) => ({ ts: new Date(FROM + s * 1000).toISOString(), namespace: 'a', pod: 'p', container: 'c', line: `deployed ${s}` })
    const got = logMarksOf(one({ store: 'loki' }), [line(20), line(10), line(-10)], false, FROM, TO)
    expect(got.marks.map((m) => m.note?.body)).toEqual(['deployed 10', 'deployed 20'])
    expect(got.marks.map((m) => m.text)).toEqual(['Deploys', 'Deploys'])
    expect(got.cut).toBe(false)
    expect(logMarksOf(one({ store: 'loki' }), Array.from({ length: GRAFANA_MARKS_MAX }, (_, i) => line(i)), false, FROM, TO).cut).toBe(true)
  })

  it('keeps a name it has no label for only in a log annotation, and reads no inherited one', () => {
    const a = one({ ext: { titleFormat: 'v {{toString}} {{app}}' } })
    expect(seriesMarksOf(a, [frame([0])], 60, FROM, TO).marks[0].note?.title).toBe('v')
    const line = { ts: new Date(FROM + 1000).toISOString(), namespace: 'a', pod: 'p', container: 'c', line: 'x' }
    expect(logMarksOf({ ...a, store: 'loki' }, [line], false, FROM, TO).marks[0].note?.title).toBe('v {{toString}} {{app}}')
    expect(one({ ext: { mappings: { time: { source: 'field', value: 'ts' } } } }).byValueTime).toBe(true)
  })

  it('draws no start line for a range that began before the dashboard\'s', () => {
    expect(seriesMarksOf(one(), [frame([-30, 30, 90])], 60, FROM, TO).marks[0].begun).toBe(true)
    expect(seriesMarksOf(one(), [frame([30, 90])], 60, FROM, TO).marks[0].begun).toBeUndefined()
    // a range on the step: the first sample read is the range's start itself
    expect(seriesMarksOf(one(), [frame([0, 60])], 60, FROM, TO).marks[0].begun).toBe(true)
    const drawn = canvas()
    drawMarks(drawn.u, [{ t: 0, tEnd: 50, begun: true, kind: 'grafana', colour: 'a', text: 'm' }], COLOURS, 1)
    expect([drawn.lines, drawn.rects.length]).toEqual([0, 1])
  })

  it('joins the bands of one colour and keeps all of them together under 0.3', () => {
    const band = (t: number, tEnd: number, colour: string): AnnotationMark => ({ t, tEnd, kind: 'grafana', colour, text: 'm' })
    const same = canvas()
    drawMarks(same.u, [band(10, 40, 'a'), band(30, 60, 'a'), band(80, 90, 'a')], COLOURS, 1)
    expect(same.rects.map((r) => [r.x, r.width, r.alpha])).toEqual([[10, 50, 0.15], [80, 10, 0.15]])
    const five = canvas()
    drawMarks(five.u, ['a', 'b', 'c', 'd', 'e'].map((c) => band(10, 40, c)), COLOURS, 1)
    expect(five.rects).toHaveLength(5)
    expect(1 - five.rects.reduce((left, r) => left * (1 - r.alpha), 1)).toBeLessThanOrEqual(0.3 + 1e-9)
    expect(five.lines).toBe(5)
  })

  it('writes three at a moment, says how many more, and cuts a long text until pinned', () => {
    const marks = Array.from({ length: 5 }, (_, i): AnnotationMark => ({ t: SEC, kind: 'grafana', text: 'm', note: { name: `n${i}`, title: '', body: '<i>long</i>', tags: [] } }))
    const out = renderToStaticMarkup(createElement(GrafanaMarkNotes, { marks, pinned: false }))
    expect(out.match(/data-testid="timeseries-readout-annotation"/g)).toHaveLength(3)
    expect(out.match(/text-fg-neutral-muted/g)).toHaveLength(1)
    expect(out).toContain('&lt;i&gt;long')
    expect(out).toContain('line-clamp-3')
    expect(renderToStaticMarkup(createElement(GrafanaMarkNotes, { marks, pinned: true }))).not.toContain('line-clamp-3')
  })

  it('tells the AI the events before the Grafana marks when there are too many', () => {
    const marks: AnnotationMark[] = [...Array.from({ length: MARKS_TOLD }, (_, i): AnnotationMark => ({ t: SEC + i, kind: 'grafana', text: 'g' })), { t: SEC + 100, kind: 'rollout', text: 'r' }]
    const told = annotationNote(marks, { fromMs: FROM, toMs: TO }).marks as { kind: string }[]
    expect(told).toHaveLength(MARKS_TOLD)
    expect(told[told.length - 1].kind).toBe('rollout')
  })

  it('keeps a mark to the panels of its filter, and says when a panel left lines out', () => {
    const mark: AnnotationMark = { t: SEC, kind: 'grafana', text: 'm', only: ['p1'] }
    const none = new Set<AnnotationKind>()
    expect(marksForPanel([mark], 'p1', undefined, none)).toHaveLength(1)
    expect(marksForPanel([mark], 'p3', undefined, none)).toHaveLength(0)
    expect(marksForPanel([{ ...mark, only: undefined, except: ['p1'] }], 'p1', undefined, none)).toHaveLength(0)
    const many = Array.from({ length: 120 }, (_, i): AnnotationMark => ({ t: SEC + i, kind: 'grafana', text: 'm' }))
    expect(panelLeftLinesOut(many, PANELS, { p1: marksForPanel(many, 'p1', undefined, none) })).toBe(true)
    expect(panelLeftLinesOut(many.slice(0, 5), PANELS, { p1: many.slice(0, 5) })).toBe(false)
  })

  it('draws a line in the colour of its annotation, and tells the tooltip the ones near the moment', () => {
    const styles: string[] = []
    const ctx2d = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {}, stroke() {}, fillRect() {}, setLineDash() {}, set strokeStyle(v: string) { styles.push(v) }, set fillStyle(_v: string) {}, set lineWidth(_v: number) {}, set globalAlpha(_v: number) {} } as unknown as CanvasRenderingContext2D
    const colours: MarkColours = { rollout: 'r', warning: 'w', event: 'e', query: 'q', note: 'n', of: (token) => `c-${token}` }
    drawMarks({ ctx: ctx2d, bbox: { left: 0, top: 0, width: 100, height: 10 }, valToPos: () => 5 }, [{ t: 1, kind: 'grafana', colour: 'state-crit', text: 'm' }], colours, 1)
    expect(styles).toEqual(['c-state-crit'])
    const band: AnnotationMark = { t: 100, tEnd: 200, kind: 'grafana', text: 'band' }
    expect(grafanaMarksNear([band, { t: 100, kind: 'note', text: 'n' }], 150, 1)).toEqual([band])
    expect(grafanaMarksNear([band], 202, 1)).toEqual([])
  })
})

const COLOURS: MarkColours = { rollout: 'r', warning: 'w', event: 'e', query: 'q', note: 'n', of: (token) => token }

function canvas() {
  const out = { lines: 0, rects: [] as { x: number; width: number; alpha: number }[] }
  let alpha = 1
  const saved: number[] = []
  const ctx2d = {
    save() { saved.push(alpha) }, restore() { alpha = saved.pop() ?? 1 }, beginPath() {}, rect() {}, clip() {}, moveTo() {}, lineTo() {}, setLineDash() {},
    stroke() { out.lines++ }, fillRect(x: number, _y: number, width: number) { out.rects.push({ x, width, alpha }) },
    set globalAlpha(v: number) { alpha = v }, set strokeStyle(_v: string) {}, set fillStyle(_v: string) {}, set lineWidth(_v: number) {},
  } as unknown as CanvasRenderingContext2D
  return Object.assign(out, { u: { ctx: ctx2d, bbox: { left: 0, top: 0, width: 100, height: 10 }, valToPos: (v: number) => v } })
}

describe('the switches', () => {
  const state = (list: GrafanaAnnotation[], over: Partial<GrafanaAnnotationsState> = {}): GrafanaAnnotationsState =>
    ({ marks: [], annotations: list, isOn: on, toggle: () => {}, over: [], skipped: [], failed: [], cut: new Set(), wholeRange: new Set(), outOfScope: new Map(), undrawable: new Set(), ...over })
  const html = (s: GrafanaAnnotationsState) => renderToStaticMarkup(createElement(GrafanaAnnotationSwitches, { state: s }))

  it('draws nothing for a dashboard with none', () => {
    expect(html(state([]))).toBe('')
    expect(html(state([one({ ext: { hide: true } })]))).toBe('')
  })

  it('has one switch each, with the name as text, and what is beside it', () => {
    const list = read(entry('<b>first</b>'), entry('second', { ext: { useValueForTime: true } }))
    const out = html(state(list, { wholeRange: new Set([0]) }))
    expect(out).toContain('&lt;b&gt;first&lt;/b&gt;')
    expect(out).not.toContain('<b>first')
    expect(out.match(/data-testid="grafana-annotation"/g)).toHaveLength(2)
    expect(out.match(/data-testid="grafana-annotation-note"/g)).toHaveLength(2)
  })
})

describe('what is said beside a switch', () => {
  const state = (list: GrafanaAnnotation[], over: Partial<GrafanaAnnotationsState> = {}): GrafanaAnnotationsState =>
    ({ marks: [], annotations: list, isOn: on, toggle: () => {}, over: [], skipped: [], failed: [], cut: new Set(), wholeRange: new Set(), outOfScope: new Map(), undrawable: new Set(), ...over })
  const html = (s: GrafanaAnnotationsState) => renderToStaticMarkup(createElement(GrafanaAnnotationSwitches, { state: s }))
  const notes = (out: string) => out.match(/data-testid="grafana-annotation-note"/g)?.length ?? 0

  it('has no switch where nothing draws it: named with the reason while on, left out while off', () => {
    const out = html(state([one()], { undrawable: new Set([0]) }))
    expect([notes(out), out.includes('<button')]).toEqual([1, false])
    expect(html(state([one({ enable: false })], { undrawable: new Set([0]) }))).toBe('')
    expect(html(state([one({ enable: false })]))).toContain('<button')
  })

  it('names a hidden one that was refused, failed, is past five or is outside the namespaces', () => {
    const a = one({ ext: { hide: true } })
    for (const over of [{ failed: [{ annotation: a, error: new Error('refused') }] }, { failed: [{ annotation: a }] }, { over: [a] }, { outOfScope: new Map([[0, ['up']]]) }]) {
      const out = html(state([a], over))
      expect([out.includes('Deploys'), notes(out)]).toEqual([true, 1])
    }
    expect(html(state([a], { outOfScope: new Map([[0, ['up']]]) }))).toContain('role="alert"')
  })
})

describe('the key of a read', () => {
  it('moves once a minute for a range whose two ends are a part of a minute apart', () => {
    const at = (toSec: number) => {
      const toMs = FROM + toSec * 1000
      const c = ctx({ fromMs: toMs - 90_000, toMs, scope: { variables: [], fromMs: toMs - 90_000, toMs } })
      const [r] = planGrafanaReads([one()], on, PANELS, c).reads
      return JSON.stringify(grafanaReadOptions(r, c, { asking: true }).queryKey)
    }
    expect(at(130)).toBe(at(170))
    expect(at(190)).not.toBe(at(130))
  })
})

describe('an annotation and the variables', () => {
  const list = [entry('Deploys', { expr: 'up{ns="$ns"}', ext: { target: { expr: 'up{ns="$ns"}' } } })]

  it('counts as a use of the variable, and takes its new name', () => {
    // held open in the bar, and counted by no badge (it is no panel)
    const chained = annotationVariables({ annotations: list }, ['ns', 'other'])
    expect(chained).toEqual(['ns'])
    expect(unusedVariables([{ name: 'ns' }, { name: 'other' }], { ns: [], other: [] }, chained, true)).toEqual([{ name: 'other' }])
    const parts: DocParts = { panels: {}, layout: {}, variables: [], annotations: list }
    const uses = variableUses('ns', parts)
    expect(uses.map((u) => u.key)).toEqual(['annotation'])
    const out = renameUses(uses, new Set(uses.map((u) => u.id)), 'ns', 'space', parts)
    expect([out.annotations?.[0].expr, out.annotations?.[0].ext?.target]).toEqual(['up{ns="$space"}', { expr: 'up{ns="$space"}' }])
  })
})

describe('the settings', () => {
  it('lists all but the built-in one', () => {
    const out = renderToStaticMarkup(createElement(GrafanaAnnotationsList, { list: [entry('b', { ext: { builtIn: 1 } }), entry('one'), entry('two')], onChange: () => {} }))
    expect(out.match(/data-testid="settings-grafana-annotation"/g)).toHaveLength(2)
  })

  it('knows the ones of Grafana\'s own in an imported file', () => {
    const stored = JSON.parse(readFileSync('../services/dashboards-service-go/internal/importer/grafana/testdata/saved-look/classic-public.stored.json', 'utf8')) as { spec: { annotations: Annotation[] } }
    const own = stored.spec.annotations.filter((a) => a.name === 'terraform' || a.name === 'oncall')
    expect(own.map(isGrafanaOwn)).toEqual([true, true])
    expect(editAnnotation(own[0], { expr: 'up' }).ext?.datasource).toEqual({ type: 'prometheus' })
    expect(isGrafanaOwn(entry('named grafana', { ext: { datasource: { type: 'prometheus', uid: 'grafana' } }, expr: undefined }))).toBe(false)
  })

  it('tells one of Grafana\'s own apart, and reads the store chosen once it has an expression', () => {
    const own = entry('tagged', { expr: undefined, ext: { datasource: { type: 'grafana', uid: '-- Grafana --' }, target: { tags: ['x'] } } })
    expect(isGrafanaOwn(own)).toBe(true)
    expect(isGrafanaOwn(entry('p'))).toBe(false)
    const next = editAnnotation(own, { expr: 'up' })
    expect(next.ext).toEqual({ datasource: { type: 'prometheus' }, target: { tags: ['x'], expr: 'up' } })
    expect(isGrafanaOwn(next)).toBe(false)
  })

  const saved = () => {
    const d = blankDashboard()
    d.metadata.title = 't'
    d.spec.annotations = [entry('built-in', { ext: { builtIn: 1 } }), entry('Deploys', { ext: { target: { expr: 'up', refId: 'A' }, titleFormat: 'x', iconColor: '#fff' } })]
    return d
  }

  it('saves an untouched dashboard as it was, with annotations and with none', () => {
    const d = saved()
    expect(applySettings(d, settingsForm(d, 'private')).spec).toEqual(d.spec)
    const bare = blankDashboard()
    expect('annotations' in applySettings(bare, settingsForm(bare, 'private')).spec).toBe(false)
  })

  it('writes an edit where Grafana reads it too, and takes the list away when all are removed', () => {
    const d = saved()
    const next = editAnnotation(d.spec.annotations?.[1] as Annotation, { expr: 'down', store: 'loki', color: 'state-ok' })
    expect(next.expr).toBe('down')
    expect(next.ext).toEqual({ target: { expr: 'down', refId: 'A' }, titleFormat: 'x', datasource: { type: 'loki' } })
    expect(grafanaAnnotationsOf({ annotations: [next] })[0].expr).toBe('down')
    expect('annotations' in applySettings(d, { ...settingsForm(d, 'private'), grafana: [] }).spec).toBe(false)
    expect(applySettings(d, { ...settingsForm(d, 'private'), grafana: [newAnnotation('n')] }).spec.annotations).toHaveLength(1)
  })

  it('refuses an annotation with no name', () => {
    const d = saved()
    expect(settingsProblems({ ...settingsForm(d, 'private'), grafana: [newAnnotation(' ')] }).map((p) => p.field)).toContain('grafana')
  })
})
