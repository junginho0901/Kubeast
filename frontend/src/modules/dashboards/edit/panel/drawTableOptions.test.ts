import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { Panel } from '../../model'
import { fieldFor } from '../../panels/common'
import { PANEL_BODY_INSET, panelBodyWidth } from '../../screenHooks'
import { cellClassOf, pickColumns, rowClassOf, rowNumberOf, tableClassOf, tableLayoutOf, widthStyle } from '../../panels/tableLayout'
import { centeredRange, drawBarValues, pathsOf, plotOptions } from '../../panels/timeseries'
import { queryReads, readsSummary, withAutoUnit, withColumnUnits } from './auto'
import { OPTION_DEFS, shownValue, valueToWrite, withOption } from './optionTable'
import { panelForm } from '../draft'

const def = (id: string) => OPTION_DEFS.find((d) => d.id === id)!

describe('bar alignment, centred axis, values, fill-to', () => {
  it('writes the bar alignment as Grafana\'s number and nothing for the centre', () => {
    const d = def('draw.barAlign')
    expect(valueToWrite(d, 'before')).toBe(-1)
    expect(valueToWrite(d, 'after')).toBe(1)
    expect(valueToWrite(d, 'center')).toBeUndefined()
    expect(shownValue(d, -1)).toBe('before')
    expect(shownValue(d, undefined)).toBe('center')
    const form = panelForm({ kind: 'timeseries', queries: [] } as Panel)
    expect(withOption(form, d, 1)?.custom).toEqual({ barAlignment: 1 })
  })

  it('hands the alignment to the bar path builder', () => {
    expect(pathsOf({ drawStyle: 'bars', barAlignment: 1 })).toBeTypeOf('function')
    expect(pathsOf({ drawStyle: 'line' })).toBeUndefined()
  })

  it('centres a range on zero by its larger side', () => {
    expect(centeredRange(-2, 10)).toEqual([-10, 10])
    expect(centeredRange(-7, 3)).toEqual([-7, 7])
    expect(centeredRange(0, 0)).toEqual([0, 1])
    const o = plotOptions({ width: 100, height: 50, fields: [{ name: 'a', token: 'x' } as never], colors: ['#fff'], fills: [undefined], axis: '#000', grid: '#111', custom: { axisCenteredZero: true }, hidden: new Set(), forced: false, fromSec: 0, toSec: 10 })
    const range = (o.scales?.y as { range: (u: unknown, a: number, b: number) => [number, number] }).range
    expect(range(null, -3, 9)).toEqual([-9, 9])
  })

  it('draws values over bars always, and in auto only for bars wide enough', () => {
    const texts: string[] = []
    const ctx = { save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, fillText: (t: string) => texts.push(t), set fillStyle(_v: string) {}, set font(_v: string) {}, set textAlign(_v: string) {}, set textBaseline(_v: string) {} }
    const u = (n: number, width: number) => ({
      ctx, bbox: { left: 0, top: 0, width, height: 100 }, valToPos: (v: number) => v, series: [{}, { show: true }],
      data: [Array.from({ length: n }, (_, i) => i), Array.from({ length: n }, (_, i) => (i === 1 ? null : i - 1))],
    }) as never
    const text = (v: number) => String(v)
    expect(drawBarValues(u(4, 400), { mode: 'auto', align: 0, colour: '#fff', text }, 1)).toBe(3)
    expect(texts).toEqual(['-1', '1', '2'])
    expect(drawBarValues(u(100, 400), { mode: 'auto', align: 0, colour: '#fff', text }, 1)).toBe(0)
    expect(drawBarValues(u(100, 400), { mode: 'always', align: 0, colour: '#fff', text }, 1)).toBe(99)
  })

  it('draws bar values only when showValues is true and the bars are not stacked', () => {
    const base = { width: 100, height: 50, fields: [{ name: 'a', token: 'x' } as never], colors: ['#fff'], fills: [undefined], axis: '#000', grid: '#111', hidden: new Set<number>(), forced: false, fromSec: 0, toSec: 10 }
    const draws = (custom: object, stack?: 'normal' | 'none') => (plotOptions({ ...base, custom, ...(stack ? { stack } : {}) }).hooks?.draw?.length ?? 0)
    expect(draws({ drawStyle: 'bars' })).toBe(0)
    expect(draws({ drawStyle: 'bars', showValues: false })).toBe(0)
    expect(draws({ drawStyle: 'bars', showValues: true })).toBe(1)
    expect(draws({ drawStyle: 'bars', showValues: true }, 'normal')).toBe(0)
    expect(draws({ drawStyle: 'line', showValues: true })).toBe(0)
    expect(def('draw.showValues').type).toBe('bool')
    expect(def('draw.showValues').fallback).toBe(false)
  })

  it('takes the panel\'s own fillBelowTo for every series, an override ahead of it', () => {
    const frame = { refId: 'A', name: 'up', labels: {}, times: [], values: [] }
    const base: Panel = { kind: 'timeseries', queries: [], ext: { 'fieldConfig.defaults.custom': { fillBelowTo: 'low' } } }
    expect(fieldFor(base, frame, 0).fillBelowTo).toBe('low')
    const over: Panel = { ...base, overrides: [{ matcher: { kind: 'byName', value: 'up' }, set: { 'custom.fillBelowTo': 'floor' } }] }
    expect(fieldFor(over, frame, 0).fillBelowTo).toBe('floor')
  })
})

describe('table columns and cell layout', () => {
  const cols = [{ label: 'pod' }, { label: 'node' }, { label: 'Value' }]

  it('keeps the named columns in the named order, every column when none is named or none matches', () => {
    expect(pickColumns(cols, ['Value', 'pod']).map((c) => c.label)).toEqual(['Value', 'pod'])
    expect(pickColumns(cols, []).length).toBe(3)
    expect(pickColumns(cols, ['zzz']).length).toBe(3)
    expect(pickColumns(cols, ['pod', 'pod', 'zzz']).map((c) => c.label)).toEqual(['pod'])
  })

  it('writes the column list as names and reads it back as a text', () => {
    const d = def('tableLayout.columns')
    expect(valueToWrite(d, ' pod , Value,, ')).toEqual(['pod', 'Value'])
    expect(valueToWrite(d, '  ')).toBeUndefined()
    expect(shownValue(d, ['pod', 'Value'])).toBe('pod, Value')
  })

  it('reads the layout from Grafana\'s names and draws the default as before', () => {
    const p: Panel = { kind: 'table', queries: [], options: { cellHeight: 'lg', columns: ['pod'] }, ext: { 'fieldConfig.defaults.custom': { align: 'center', cellOptions: { wrapText: true }, minWidth: 120 } } }
    expect(tableLayoutOf(p)).toEqual({ columns: ['pod'], align: 'center', wrap: true, cellHeight: 'lg', minWidth: 120, width: 0, rowNumbers: false, zebra: false, typeIcons: false, hoverOverflow: false, wrapHeader: false, maxRowHeight: 0 })
    const plain = tableLayoutOf({ kind: 'table', queries: [] })
    expect(cellClassOf(plain, true)).toBe('px-2 py-1 text-right font-mono')
    expect(cellClassOf(plain, false)).toBe('px-2 py-1')
    expect(cellClassOf(tableLayoutOf(p), false)).toBe('px-2 py-3 text-center whitespace-pre-wrap break-words')
  })

  it('shows the wrap switch on for a table that writes nothing, and wrapText false keeps a cell on one line', () => {
    const d = def('tableLayout.wrap')
    expect(shownValue(d, undefined)).toBe(true)
    expect(valueToWrite(d, true)).toBeUndefined()
    expect(valueToWrite(d, false)).toBe(false)
    const off: Panel = { kind: 'table', queries: [], ext: { 'fieldConfig.defaults.custom': { cellOptions: { wrapText: false } } } }
    expect(cellClassOf(tableLayoutOf(off), false)).toBe('px-2 py-1 whitespace-nowrap')
  })

  it('fixes a column\'s width with custom.width, over the least width', () => {
    const p: Panel = { kind: 'table', queries: [], ext: { 'fieldConfig.defaults.custom': { width: 150, minWidth: 80 } } }
    expect(widthStyle(tableLayoutOf(p))).toEqual({ width: 150, minWidth: 150, maxWidth: 150 })
    expect(widthStyle(tableLayoutOf({ kind: 'table', queries: [], ext: { 'fieldConfig.defaults.custom': { minWidth: 80 } } }))).toEqual({ minWidth: 80 })
    expect(widthStyle(tableLayoutOf({ kind: 'table', queries: [] }))).toBeUndefined()
  })

  it('reads row numbers, stripes, type icons and hover overflow, and numbers rows across pages', () => {
    const p: Panel = { kind: 'table', queries: [], options: { showRowNumbers: true, zebra: true, showTypeIcons: true }, ext: { 'fieldConfig.defaults.custom': { hoverOverflow: true, width: 100, cellOptions: { wrapText: true } } } }
    const l = tableLayoutOf(p)
    expect([l.rowNumbers, l.zebra, l.typeIcons, l.hoverOverflow]).toEqual([true, true, true, true])
    expect(rowClassOf(l, 0)).toBe('')
    // the stripe is not the card's own face (bg-bg-layer-default), or it cannot be seen
    expect(rowClassOf(l, 1)).toBe('bg-bg-neutral-weak/40')
    expect(rowClassOf(l, 1)).not.toMatch(/bg-bg-layer-default/)
    expect(rowClassOf(tableLayoutOf({ kind: 'table', queries: [] }), 1)).toBe('')
    expect(rowNumberOf(0, 0)).toBe(1)
    expect(rowNumberOf(50, 2)).toBe(53)
    // a fixed width leaves the table as wide as its columns, not stretched to the panel
    expect(tableClassOf(l)).toBe('w-max table-fixed text-left text-xs')
    expect(tableClassOf(tableLayoutOf({ kind: 'table', queries: [], ext: { 'fieldConfig.defaults.custom': { hoverOverflow: true } } }))).toBe('w-full table-fixed text-left text-xs')
    expect(tableClassOf(tableLayoutOf({ kind: 'table', queries: [] }))).toBe('w-full text-left text-xs')
    // hover overflow wins over wrapText: one line, never pre-wrap
    expect(cellClassOf(l, false)).toContain('truncate')
    expect(cellClassOf(l, false)).not.toContain('whitespace-pre-wrap')
    expect(cellClassOf(l, false)).not.toContain('max-w-xs')
    for (const id of ['tableLayout.rowNumbers', 'tableLayout.zebra', 'tableLayout.typeIcons', 'tableLayout.hoverOverflow']) {
      expect(valueToWrite(def(id), true)).toBe(true)
      expect(valueToWrite(def(id), false)).toBeUndefined()
    }
  })

  it('keeps the table\'s links on every column, not only the shown ones', () => {
    const src = readFileSync(resolve(__dirname, '../../panels/TablePanel.tsx'), 'utf8')
    expect(src).toMatch(/rowSelectOf\(panel, allColumns/)
    expect(src).toMatch(/linkRowOf\(r, allColumns\)/)
  })
})

describe('automatic units of a table', () => {
  const q = (refId: string, expr: string) => ({ refId, store: 'prometheus', expr })

  it('gives a one-query table the unit its metric suggests', () => {
    expect(withAutoUnit({ kind: 'table', queries: [q('A', 'node_memory_MemAvailable_bytes')] }).fieldDefaults?.unit).toBe('bytes')
  })

  it('gives each value column of a several-query table its own unit, under the panel\'s own overrides', () => {
    const p: Panel = { kind: 'table', queries: [q('A', 'node_memory_MemAvailable_bytes'), q('B', 'node_boot_time_seconds + 1'), q('C', 'up')] }
    const out = withColumnUnits(p)
    expect(out.overrides?.map((o) => [o.matcher.value, o.set.unit])).toEqual([['A', 'bytes']])
    const own: Panel = { ...p, overrides: [{ matcher: { kind: 'byRefId', value: 'A' }, set: { unit: 'short' } }] }
    expect(withColumnUnits(own)).toBe(own)
    expect(withColumnUnits({ ...p, fieldDefaults: { unit: 'short' } }).overrides).toBeUndefined()
    const ts: Panel = { ...p, kind: 'timeseries' }
    expect(withColumnUnits(ts)).toBe(ts)
  })
})

describe('the real values behind a blank max data points and min interval', () => {
  const p: Panel = { kind: 'timeseries', queries: [] }

  it('works them out from the range and the width as the read does', () => {
    expect(queryReads(p, 3_600_000, 0)).toBeNull()
    expect(queryReads(p, 3_600_000, 900)).toEqual({ maxDataPoints: 900, interval: '15s', fromPanel: false })
    expect(queryReads(p, 86_400_000, 900)?.interval).toBe('2m')
  })

  it('takes the panel\'s own points and smallest interval', () => {
    const own: Panel = { ...p, ext: { maxDataPoints: 100, interval: '1m' } }
    expect(queryReads(own, 3_600_000, 0)).toEqual({ maxDataPoints: 100, interval: '1m', fromPanel: true })
  })

  it('reads with the width PanelFrame reads: its own less the border and the body padding', () => {
    const src = readFileSync(resolve(__dirname, '../../PanelFrame.tsx'), 'utf8')
    expect(src).toMatch(/rounded-xl border /)
    expect(src).toMatch(/ref=\{bodyRef\} className="[^"]*\bpx-3\b/)
    expect(PANEL_BODY_INSET).toBe(2 + 24)
    expect(panelBodyWidth(900)).toBe(874)
    expect(panelBodyWidth(0)).toBe(0)
  })

  it('says both in the collapsed line', () => {
    expect(readsSummary({ maxDataPoints: 912, interval: '15s' }, { points: 'Max data points', interval: 'Interval' })).toBe('Max data points = 912 · Interval = 15s')
  })
})
