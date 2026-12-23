import { describe, expect, it } from 'vitest'

import { applyPanelForm, panelForm } from './edit/draft'
import { AUTO_MAX_ROWS, AUTO_MIN_ROWS, FIT_FLIP_MS, fitCells, fitKey, fitReport, fitsContent, fitsHeight, measuredRows, rowsFor } from './autoHeight'
import type { Panel } from './model'

// A panel that fits its height to its drawn content: off unless the panel says so, rows from the measured pixels, and the
// panels below move with it.

describe('whether a panel fits its height', () => {
  it('is off unless ext.autoHeight is true', () => {
    expect(fitsHeight(undefined)).toBe(false)
    expect(fitsHeight({})).toBe(false)
    expect(fitsHeight({ autoHeight: 'yes' })).toBe(false)
    expect(fitsHeight({ autoHeight: true })).toBe(true)
  })

  it('is written to ext and back out of it by the panel form, leaving the other ext keys', () => {
    const p: Panel = { kind: 'table', ext: { transparent: true } }
    const on = applyPanelForm(p, { ...panelForm(p), autoHeight: true })
    expect(on.ext).toEqual({ transparent: true, autoHeight: true })
    expect(panelForm(on).autoHeight).toBe(true)
    expect(applyPanelForm(on, { ...panelForm(on), autoHeight: false }).ext).toEqual({ transparent: true })
    expect(panelForm({ kind: 'table' }).autoHeight).toBe(false)
  })
})

describe('the rows a content takes', () => {
  it('counts 30 px rows with 8 px between, rounding a pixel of measure away', () => {
    // 4 rows are 4*30 + 3*8 = 144 px
    expect(rowsFor(144)).toBe(4)
    expect(rowsFor(145)).toBe(4)
    expect(rowsFor(146)).toBe(5)
    expect(rowsFor(143)).toBe(4)
  })

  it('stays between the least and the most rows, and takes nothing it cannot read as pixels', () => {
    expect(rowsFor(10)).toBe(AUTO_MIN_ROWS)
    expect(rowsFor(100_000)).toBe(AUTO_MAX_ROWS)
    expect(rowsFor(Number.NaN)).toBe(AUTO_MIN_ROWS)
    expect(rowsFor(-5)).toBe(AUTO_MIN_ROWS)
  })

})

describe('which panels take the rows of their content', () => {
  const on = (kind: string, more: Record<string, unknown> = {}) => ({ kind, ext: { autoHeight: true }, ...more }) as Panel

  it('takes tables, lists, logs and text that ask', () => {
    for (const kind of ['table', 'datagrid', 'logs', 'text', 'alertlist', 'dashlist', 'annolist', 'issues']) expect(fitsContent(on(kind)), kind).toBe(true)
    expect(fitsContent({ kind: 'table' } as Panel)).toBe(false)
    expect(fitsContent(undefined)).toBe(false)
  })

  it('leaves charts at their saved height', () => {
    for (const kind of ['timeseries', 'stat', 'gauge', 'bargauge', 'barchart', 'piechart', 'heatmap', 'canvas', 'geomap', 'nodeGraph', 'traces']) expect(fitsContent(on(kind)), kind).toBe(false)
  })

  it('leaves a table that takes its page size from its height', () => {
    expect(fitsContent(on('table', { options: { footer: { enablePagination: true } } }))).toBe(false)
    expect(fitsContent(on('table', { options: { footer: { enablePagination: true }, pageSize: 10 } }))).toBe(true)
  })
})

describe('the rows a measure reports', () => {
  const at = (height: number, width = 600, waiting = false) => ({ height, width, waiting })
  const rows = (n: number) => n * 38 - 8

  it('reports nothing of a panel that waits or is not laid out, so the last report stays', () => {
    expect(fitReport([], at(rows(4), 600, true), 0)).toBeUndefined()
    expect(fitReport([], at(0), 0)).toBeUndefined()
    expect(fitReport([], at(Number.NaN), 0)).toBeUndefined()
  })

  it('shrinks and grows with the content', () => {
    expect(fitReport([], at(rows(4)), 0)).toBe(4)
    expect(fitReport([{ rows: 30, width: 600, at: 0 }], at(rows(4)), 10)).toBe(4)
    expect(fitReport([{ rows: 30, width: 600, at: 0 }, { rows: 4, width: 600, at: 10 }], at(rows(30)), 20)).toBe(30)
  })

  it('holds the larger rows when the width flips them back and forth', () => {
    const trail = [{ rows: 10, width: 600, at: 0 }, { rows: 9, width: 615, at: 16 }]
    expect(fitReport(trail, at(rows(10), 600), 32)).toBe(10)
    expect(fitReport([{ rows: 9, width: 615, at: 0 }, { rows: 10, width: 600, at: 16 }], at(rows(9), 615), 32)).toBe(10)
    // later than a second it is a change like any other
    expect(fitReport([{ rows: 9, width: 615, at: 0 }, { rows: 10, width: 600, at: 16 }], at(rows(9), 615), FIT_FLIP_MS)).toBe(9)
  })
})

describe('the measures of repeated rows', () => {
  const cells = [{ key: 'a', x: 0, y: 0, w: 24, h: 8 }]

  it('keeps each value of a repeated row apart', () => {
    const held = { [fitKey(0, 'x', 'a')]: 3, [fitKey(0, 'y', 'a')]: 30 }
    expect(measuredRows(cells, held, 0, 'x')).toEqual({ a: 3 })
    expect(measuredRows(cells, held, 0, 'y')).toEqual({ a: 30 })
    expect(measuredRows(cells, held, 0, undefined)).toEqual({})
  })
})

describe('the cells after the measured rows', () => {
  const cell = (key: string, x: number, y: number, w: number, h: number) => ({ key, x, y, w, h })

  it('changes nothing when nothing is measured', () => {
    const cells = [cell('a', 0, 0, 12, 6), cell('b', 12, 0, 12, 6), cell('c', 0, 6, 24, 4)]
    expect(fitCells(cells, {})).toEqual(cells)
  })

  it('moves a panel up when the one above it shrinks, and down when it grows', () => {
    const cells = [cell('a', 0, 0, 12, 10), cell('c', 0, 10, 12, 4)]
    expect(fitCells(cells, { a: 4 }).find((c) => c.key === 'c')).toMatchObject({ y: 4, h: 4 })
    expect(fitCells(cells, { a: 13 }).find((c) => c.key === 'c')).toMatchObject({ y: 13 })
  })

  it('moves only the panels under the columns that changed', () => {
    const cells = [cell('a', 0, 0, 12, 10), cell('b', 12, 0, 12, 10), cell('c', 12, 10, 12, 4), cell('d', 0, 10, 12, 4)]
    const out = fitCells(cells, { a: 4 })
    expect(out.find((c) => c.key === 'c')?.y).toBe(10)
    expect(out.find((c) => c.key === 'd')?.y).toBe(4)
  })

  it('passes a move down a column, and keeps a gap the author left', () => {
    const cells = [cell('a', 0, 0, 24, 10), cell('b', 0, 12, 24, 6), cell('c', 0, 20, 24, 4)]
    const out = fitCells(cells, { a: 5, b: 3 })
    expect(out.find((c) => c.key === 'b')).toMatchObject({ y: 7, h: 3 })
    // a ends 5 rows earlier, b 3 rows shorter: c moves up 8, keeping its 2-row gap under b
    expect(out.find((c) => c.key === 'c')?.y).toBe(12)
  })

  it('returns the cells in the order they came', () => {
    const cells = [cell('z', 0, 8, 24, 4), cell('a', 0, 0, 24, 8)]
    expect(fitCells(cells, { a: 3 }).map((c) => c.key)).toEqual(['z', 'a'])
  })
})
