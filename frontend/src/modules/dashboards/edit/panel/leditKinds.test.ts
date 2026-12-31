import { describe, expect, it } from 'vitest'

import { marksForPanel, type AnnotationMark } from '../../annotations'
import type { Panel } from '../../model'
import type { Frame } from '../../queries'
import { codeLanguageOf, fieldFor, seriesByToken, subtitleOn, valueColouring } from '../../panels/common'
import { annoWindow } from '../../panels/annoWindow'
import { dashLinkOptions } from '../../panels/dashListLink'
import { cellStyleOf, footerSpecOf, tableOptionsOf } from '../../panels/table'
import { logOptionsOf } from '../../logview/lineView'
import { positionToken } from '../../format'
import { applyPanelForm, panelForm } from '../draft'
import { colourModesFor, COLOR_MODES, POSITION_MODES } from './colourModes'
import { changedTotal, defaultsPatch } from './optionsState'
import { visibleSpecs } from './optionSpecs'
import { active, blank, checkCase, choose, customOfPanel, defOf, notOffered, offered, shown, writtenOf, type Case } from './leditKit'

// L, logs, table, text, colours, annotations, lists and the candlestick: each option changed as the pane changes it, written where
// the drawing reads it, and read by the drawing code's reader (or, where the panel reads it inline, by the key it names).

const opts = (p: Panel) => (p.options ?? {}) as Record<string, unknown>
const lo = (p: Panel) => logOptionsOf(opts(p))
const cell = (p: Panel) => cellStyleOf((customOfPanel(p) as { cellOptions?: unknown }).cellOptions)

const TABLE: Case[] = [
  { id: 'table.footerFields', kinds: ['table'], chosen: 'n, m', written: ['n', 'm'], read: (p) => footerSpecOf(p).fields, got: ['n', 'm'], dflt: [] },
  { id: 'table.countRows', kinds: ['table'], chosen: true, written: true, read: (p) => footerSpecOf(p).countRows, got: true, dflt: false },
  { id: 'table.pagination', kinds: ['table'], chosen: true, written: true, read: (p) => tableOptionsOf(p).pageSize, got: 10, dflt: 0 },
  { id: 'table.cell', kinds: ['table'], chosen: 'pill', written: 'pill', read: (p) => cell(p).kind, got: 'pill', dflt: 'auto' },
  { id: 'table.cellMode', kinds: ['table'], chosen: 'lcd', written: 'lcd', read: (p) => cell(p).mode, got: 'lcd', dflt: 'basic' },
  { id: 'table.cellValue', kinds: ['table'], chosen: 'text', written: 'text', read: (p) => cell(p).valueDisplay, got: 'text', dflt: 'color' },
  { id: 'table.cellRow', kinds: ['table'], chosen: true, written: true, read: (p) => cell(p).applyToRow, got: true, dflt: false },
]

const LOGS: Case[] = [
  { id: 'logs.resolution', kinds: ['logs'], chosen: 'ns', written: 'ns', read: (p) => lo(p).resolution, got: 'ns', dflt: undefined },
  { id: 'logs.fields', kinds: ['logs'], chosen: 'pod, level', written: ['pod', 'level'], read: (p) => lo(p).columns, got: ['pod', 'level'], dflt: [] },
  { id: 'logs.level', kinds: ['logs'], chosen: false, written: false, read: (p) => lo(p).showLevel, got: false, dflt: true },
  { id: 'logs.fontSize', kinds: ['logs'], chosen: 'small', written: 'small', read: (p) => lo(p).small, got: true, dflt: false },
  { id: 'logs.highlight', kinds: ['logs'], chosen: true, written: true, read: (p) => lo(p).highlight, got: true, dflt: false },
  { id: 'logs.details', kinds: ['logs'], chosen: false, written: false, read: (p) => lo(p).detailsOn, got: false, dflt: true },
  { id: 'logs.detailsMode', kinds: ['logs'], chosen: 'inline', written: 'inline', read: (p) => lo(p).inline, got: true, dflt: false },
  { id: 'logs.labelRule', kinds: ['logs'], chosen: 'common', written: true, read: (p) => [lo(p).showCommon, lo(p).uniqueRule], got: [true, true], dflt: [false, false] },
  { id: 'logs.controls', kinds: ['logs'], chosen: false, written: false, read: (p) => lo(p).controls, got: false, dflt: true },
  { id: 'logs.streamLabels', kinds: ['logs'], chosen: 'unique', written: 'unique', read: (p) => lo(p).streamLabelRule, got: true, dflt: false },
  { id: 'logs.fieldsOnly', kinds: ['logs'], chosen: true, written: true, read: (p) => lo(p).fieldsOnly, got: true, dflt: false },
  { id: 'logs.dedupRule', kinds: ['logs'], chosen: 'grafana', written: 'grafana', read: (p) => lo(p).documentedDedup, got: true, dflt: false },
]

describe('logs, table and the other kinds: changed in the editor, written in the panel, read by the drawing code', () => {
  for (const [name, cases] of [['table', TABLE], ['logs', LOGS]] as const) {
    describe(name, () => {
      for (const c of cases) it(`${c.id} on ${c.kinds.join(', ')}`, () => checkCase(c))
    })
  }

  it('offers each option to the kinds that read it and to no other', () => {
    for (const c of [...TABLE, ...LOGS]) notOffered(c.id, c.kinds)
    notOffered('table.pagination', ['table'])
  })

  it('takes both level keys away when the level is turned back on', () => {
    const on = choose(blank('logs', { options: { showLogLevel: false } }), 'logs.level', true)
    expect(on.options?.showLogLevel).toBeUndefined()
    expect(on.options?.showLevel).toBeUndefined()
    expect(lo(on).showLevel).toBe(true)
  })

  it('writes the labels column rule as the three states the logs panel tells apart: no key, false and true', () => {
    const unique = choose(blank('logs'), 'logs.labelRule', 'unique')
    expect(opts(unique).showCommonLabels).toBe(false)
    expect(shown(unique, 'logs.labelRule')).toBe('unique')
    expect(typeof opts(unique).showCommonLabels).toBe('boolean')
    expect(writtenOf(choose(unique, 'logs.labelRule', 'all'), 'logs.labelRule')).toBeUndefined()
    expect(shown(blank('logs'), 'logs.labelRule')).toBe('all')
  })

  it('reads the labels column rule as the logs panel does: no key, the unique rule (false) or the unique rule with the shared labels (true)', () => {
    expect(lo(blank('logs'))).toMatchObject({ showCommon: false, uniqueRule: false })
    expect(lo(choose(blank('logs'), 'logs.labelRule', 'unique'))).toMatchObject({ showCommon: false, uniqueRule: true })
    expect(lo(choose(blank('logs'), 'logs.labelRule', 'common'))).toMatchObject({ showCommon: true, uniqueRule: true })
  })

  it('waits the log details mode for the details, and the footer fields and row count for the footer', () => {
    expect(active(blank('logs'), 'logs.detailsMode')).toBe(true)
    expect(active(choose(blank('logs'), 'logs.details', false), 'logs.detailsMode')).toBe(false)
    expect(active(blank('table'), 'table.footerFields')).toBe(false)
    expect(active(choose(blank('table'), 'table.footer', true), 'table.countRows')).toBe(true)
  })

  it('writes the footer calculations as the list the table reads, the first as before and the others as more lines', () => {
    const p = choose(blank('table'), 'table.footerCalc', ['sum', 'max'])
    expect(opts(p)).toEqual({ footer: { reducer: ['sum', 'max'] } })
    expect(footerSpecOf(p).calcs).toEqual(['sum', 'max'])
    expect(tableOptionsOf(p).footer.calc).toBe('sum')
    // none chosen is the sum the table draws, written as nothing
    expect(footerSpecOf(choose(p, 'table.footerCalc', [])).calcs).toEqual(['sum'])
    expect(choose(p, 'table.footerCalc', []).options).toBeUndefined()
    expect(shown(blank('table'), 'table.footerCalc')).toEqual([])
  })

  it('shows the cell sub-options for the cell types that read them only', () => {
    expect(active(blank('table'), 'table.cellMode')).toBe(false)
    expect(active(choose(blank('table'), 'table.cell', 'gauge'), 'table.cellMode')).toBe(true)
    expect(active(choose(blank('table'), 'table.cell', 'gauge'), 'table.cellValue')).toBe(true)
    expect(active(choose(blank('table'), 'table.cell', 'color-background'), 'table.cellValue')).toBe(false)
    expect(active(choose(blank('table'), 'table.cell', 'color-background'), 'table.cellRow')).toBe(true)
    // the kinds the drawing took as plain before are chosen and read now
    for (const type of ['color-text', 'pill', 'json-view']) expect(cell(choose(blank('table'), 'table.cell', type)).kind).toBe(type)
    expect(tableOptionsOf(choose(blank('table'), 'table.cell', 'color-text')).cell).toBe('color-text')
  })

  it('writes the code language of a text panel and keeps the other code settings', () => {
    const text = { kind: 'text', options: { mode: 'code', content: 'a', code: { showLineNumbers: true } } } as Panel
    expect(panelForm(text).textLanguage).toBe('')
    const json = applyPanelForm(text, { ...panelForm(text), textLanguage: 'json' })
    expect(json.options).toEqual({ mode: 'code', content: 'a', code: { showLineNumbers: true, language: 'json' } })
    expect(panelForm(json).textLanguage).toBe('json')
    expect(codeLanguageOf(json.options as Record<string, unknown>)).toBe('json')
    expect(codeLanguageOf(text.options as Record<string, unknown>)).toBe('plaintext')
    expect(codeLanguageOf({ code: { language: 'YAML' } })).toBe('yaml')
    // a panel opened and saved with no change keeps an empty `code` it holds
    const emptyCode = { kind: 'text', options: { mode: 'code', content: 'a', code: {} } } as Panel
    expect(applyPanelForm(emptyCode, panelForm(emptyCode))).toBe(emptyCode)
    expect(applyPanelForm(emptyCode, { ...panelForm(emptyCode), textContent: 'b' }).options).toEqual({ mode: 'code', content: 'b', code: {} })
    const plain = applyPanelForm(json, { ...panelForm(json), textLanguage: '' })
    expect(plain.options).toEqual({ mode: 'code', content: 'a', code: { showLineNumbers: true } })
    // a panel with no code settings gets none back when the language is cleared
    const bare = { kind: 'text', options: { mode: 'code', content: 'a' } } as Panel
    expect(applyPanelForm(applyPanelForm(bare, { ...panelForm(bare), textLanguage: 'yaml' }), { ...panelForm(bare), textLanguage: '' }).options).toEqual({ mode: 'code', content: 'a' })
    expect(applyPanelForm(bare, panelForm(bare))).toBe(bare)
  })

  it('offers the schemes that run along the value to the kinds that read them, and colours a value by them', () => {
    for (const kind of ['timeseries', 'stat', 'gauge', 'bargauge', 'barchart']) expect(colourModesFor(kind)).toEqual([...COLOR_MODES, ...POSITION_MODES])
    for (const kind of ['table', 'piechart', 'heatmap', 'logs', 'xychart']) expect(colourModesFor(kind), kind).toEqual(COLOR_MODES)
    // a bar chart colours its bars by the scheme (valueColouring with no default colouring)
    const bars = blank('barchart')
    expect(valueColouring(applyPanelForm(bars, { ...panelForm(bars), colorMode: 'continuous-GrYlRd' }), false)).toBe('continuous-GrYlRd')
    for (const mode of POSITION_MODES) {
      const stat = blank('stat')
      const p = applyPanelForm(stat, { ...panelForm(stat), colorMode: mode })
      expect(valueColouring(p), mode).toBe(mode)
    }
    expect(positionToken('continuous-GrYlRd', 0)).toBe('state-ok')
    expect(positionToken('continuous-GrYlRd', 1)).toBe('state-crit')
  })

  it('writes the series colour rule of a time series under the colour scheme and keeps the rest of that key', () => {
    const p = choose(blank('timeseries'), 'colour.seriesBy', 'max')
    expect(p.ext).toEqual({ 'fieldConfig.defaults.color': { seriesBy: 'max' } })
    // the colour of each series under the scheme follows the value the key names: the series (1, 9) against (5, 6)
    const frame = (name: string, values: number[]) => ({ refId: 'A', name, labels: {}, times: values.map((_, i) => i), values }) as Frame
    const a = frame('a', [1, 9])
    const pool = [1, 9, 5, 6]
    const under = (by: string) => {
      const panel = applyPanelForm(choose(blank('timeseries'), 'colour.seriesBy', by), { ...panelForm(choose(blank('timeseries'), 'colour.seriesBy', by)), colorMode: 'continuous-GrYlRd' })
      return seriesByToken(panel, a, fieldFor(panel, a, 0), pool)
    }
    expect(under('min')).toBe('state-ok')
    expect(under('max')).toBe('state-crit')
    expect(shown(p, 'colour.seriesBy')).toBe('max')
    const kept = { kind: 'timeseries', ext: { 'fieldConfig.defaults.color': { mode: 'continuous-GrYlRd', seriesBy: 'min' } } } as Panel
    expect(choose(kept, 'colour.seriesBy', 'last').ext).toEqual({ 'fieldConfig.defaults.color': { mode: 'continuous-GrYlRd' } })
    expect(defOf('colour.seriesBy').fallback).toBe('last')
  })

  it('writes the annotation marks a time series draws and the description as the subtitle, in the panel ext', () => {
    const marks: AnnotationMark[] = [
      { t: 1, kind: 'rollout', text: 'r' }, { t: 2, kind: 'warning', text: 'w' }, { t: 3, kind: 'event', text: 'e' },
    ]
    const off = new Set<never>()
    const kinds = (p: Panel) => marksForPanel(marks, 'a', p.ext, off).map((m) => m.kind)
    expect(kinds(blank('timeseries'))).toEqual(['rollout', 'warning', 'event'])
    expect(kinds(choose(blank('timeseries'), 'annot.hidden', true))).toEqual([])
    expect(kinds(choose(blank('timeseries'), 'annot.layers', ['warning']))).toEqual(['warning'])
    expect(kinds(choose(blank('timeseries'), 'annot.exclude', ['warning', 'event']))).toEqual(['rollout'])
    const hidden = choose(blank('timeseries'), 'annot.hidden', true)
    expect(hidden.ext).toEqual({ 'kubeast.annotations': { hidden: true } })
    expect(active(hidden, 'annot.layers')).toBe(false)
    expect(active(blank('timeseries'), 'annot.layers')).toBe(true)
    expect(choose(hidden, 'annot.hidden', false).ext).toBeUndefined()
    // the marks are drawn on a time series only
    for (const id of ['annot.hidden', 'annot.layers', 'annot.exclude']) notOffered(id, ['timeseries'])
    expect(offered('trend', 'annot.hidden')).toBe(false)
    const sub = choose(blank('stat'), 'panel.subtitle', true)
    expect(sub.ext).toEqual({ descriptionAsSubtitle: true })
    expect(subtitleOn(sub)).toBe(true)
    expect(subtitleOn(blank('stat'))).toBe(false)
    expect(choose(sub, 'panel.subtitle', false).ext).toBeUndefined()
  })

  it('counts each changed setting once in the total: an option, and the ext keys of the tooltip', () => {
    const p = choose(choose(choose(blank('timeseries'), 'legend.mode', 'table'), 'tooltip.showTotal', true), 'tooltip.sharedMode', 'filtered')
    expect(changedTotal(panelForm(p))).toBe(2)
    expect(changedTotal(panelForm(blank('timeseries')))).toBe(0)
    expect(changedTotal({ ...panelForm(p), ...defaultsPatch(panelForm(p)) })).toBe(0)
  })

  it('has the candlestick show the fields its mode draws, as Grafana does', () => {
    const ids = (o: Record<string, unknown>) => visibleSpecs('candlestick', o).map((s) => s.id)
    expect(ids({})).toEqual(['mode', 'candleStyle', 'colorStrategy', 'open', 'high', 'low', 'close', 'volume', 'includeAllFields'])
    expect(ids({ mode: 'candles' })).toEqual(['mode', 'candleStyle', 'colorStrategy', 'open', 'high', 'low', 'close', 'includeAllFields'])
    expect(ids({ mode: 'volume' })).toEqual(['mode', 'colorStrategy', 'open', 'close', 'volume'])
    expect(visibleSpecs('trend', {}).map((s) => s.id)).toEqual(['xField'])
  })

  it('writes the dashboard list link switches and the annotations list window where the lists read them', () => {
    expect(dashLinkOptions({ keepTime: true, includeVars: true })).toEqual({ keepTime: true, includeVars: true })
    expect(dashLinkOptions({})).toEqual({ keepTime: false, includeVars: false })
    expect(annoWindow(1_000_000, { navigateBefore: '1h', navigateAfter: '5m' }, 9_000_000)).toEqual({ fromMs: 1_000_000 - 3_600_000, toMs: 1_000_000 + 300_000 })
    expect(annoWindow(1_000_000, {}, 9_000_000)).toEqual({ fromMs: 1_000_000 - 600_000, toMs: 1_000_000 + 600_000 })
  })
})
