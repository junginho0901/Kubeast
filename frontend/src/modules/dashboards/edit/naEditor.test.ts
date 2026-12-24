import { describe, expect, it } from 'vitest'

import type { Override, Panel, Query } from '../model'
import { fieldFor } from '../panels/common'
import { panelTime } from '../timeCompare'
import { tableOfTables } from '../panels/table'
import { applyPanelForm, moveToStore, panelForm, panelFormProblems, relativeTimeOk } from './draft'
import { overridesOf, overrideRows } from './overrides'

// N-A: the panel's own time (GR-K3), a store change's notice (SU-G7) and a series' fillBelowTo (GR-G2).

const base: Panel = { kind: 'timeseries', title: 't', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] }

describe('panel time fields (GR-K3)', () => {
  it('start empty and write nothing back when untouched', () => {
    const f = panelForm(base)
    expect([f.timeFrom, f.timeShift]).toEqual(['', ''])
    expect(applyPanelForm(base, f)).toBe(base)
  })

  it('write ext.timeFrom and ext.timeShift, which the panel reads, and take them out when emptied', () => {
    const out = applyPanelForm(base, { ...panelForm(base), timeFrom: ' 6h ', timeShift: '1d' })
    expect(out.ext).toEqual({ timeFrom: '6h', timeShift: '1d' })
    const t = panelTime(out, 10 * 86_400_000, 11 * 86_400_000)
    expect(t.shiftMs).toBe(86_400_000)
    expect(t.toMs - t.fromMs).toBe(6 * 3_600_000)
    const back = applyPanelForm(out, { ...panelForm(out), timeFrom: '' })
    expect(back.ext).toEqual({ timeShift: '1d' })
    expect(applyPanelForm(back, { ...panelForm(back), timeShift: '' }).ext).toBeUndefined()
  })

  it('judges a relative time and a shift the panel could not read', () => {
    expect(relativeTimeOk('1h')).toBe(true)
    expect(relativeTimeOk('now-6h')).toBe(true)
    expect(relativeTimeOk('yesterday')).toBe(false)
    const f = { ...panelForm(base), timeFrom: 'soon', timeShift: '-1h' }
    expect(panelFormProblems(f).filter((p) => p.code === 'span').map((p) => p.field)).toEqual(['timeFrom', 'timeShift'])
    expect(panelFormProblems({ ...f, timeFrom: '30m', timeShift: '2d' }).filter((p) => p.code === 'span')).toEqual([])
  })

  it('keeps an imported value as it is until the person changes it', () => {
    const imported: Panel = { ...base, ext: { timeFrom: 'now-1h', other: 1 } }
    expect(panelForm(imported).timeFrom).toBe('now-1h')
    expect(applyPanelForm(imported, { ...panelForm(imported), timeShift: '1h' }).ext).toEqual({ timeFrom: 'now-1h', other: 1, timeShift: '1h' })
  })
})

describe('a store change (SU-G7)', () => {
  const q: Query = { refId: 'A', store: 'prometheus', source: 'main', expr: 'up', exemplar: true }
  it('keeps the text, clears the source and exemplars and says so', () => {
    const m = moveToStore(q, 'loki')
    expect(m.query).toMatchObject({ store: 'loki', expr: 'up', source: undefined, exemplar: undefined })
    expect(m.kept).toBe(true)
    expect(m.dropped).toEqual(['source', 'exemplar'])
  })
  it('says nothing for an empty query with nothing to clear, and nothing for the same store', () => {
    expect(moveToStore({ refId: 'A', store: 'prometheus', expr: '' }, 'loki')).toMatchObject({ kept: false, dropped: [] })
    expect(moveToStore(q, 'prometheus')).toMatchObject({ kept: false, dropped: [] })
  })
  it('keeps exemplars when the store stays Prometheus', () => {
    expect(moveToStore({ ...q, store: 'loki', exemplar: undefined }, 'prometheus').dropped).toEqual(['source'])
  })
})

describe('fillBelowTo of an override (GR-G2)', () => {
  const imported: Override[] = [{ matcher: { kind: 'byName', value: 'upper' }, set: { 'custom.fillBelowTo': 'lower', 'custom.lineWidth': 2 } }]
  it('reads the key into the row and writes nothing back when untouched', () => {
    const rows = overrideRows(imported)
    expect(rows[0].fillBelowTo).toBe('lower')
    expect(overridesOf(imported, rows)).toBe(imported)
  })
  it('writes and clears the key and keeps the others', () => {
    const rows = overrideRows(imported)
    const out = overridesOf(imported, [{ ...rows[0], fillBelowTo: ' base ' }]) as Override[]
    expect(out[0].set).toEqual({ 'custom.fillBelowTo': 'base', 'custom.lineWidth': 2 })
    const cleared = overridesOf(imported, [{ ...rows[0], fillBelowTo: '' }]) as Override[]
    expect(cleared[0].set).toEqual({ 'custom.lineWidth': 2 })
  })
  it('is what the drawing reads for that series', () => {
    const panel: Panel = { ...base, overrides: [{ matcher: { kind: 'byName', value: 'upper' }, set: { 'custom.fillBelowTo': 'lower' } }] }
    const f = fieldFor(panel, { refId: 'A', name: 'upper', labels: {}, times: [], values: [] }, 0)
    expect(f.fillBelowTo).toBe('lower')
    const written = applyPanelForm(base, { ...panelForm(base), overrides: [{ ...overrideRows(undefined)[0], ...{ kind: 'byName', value: 'upper', unit: '', decimals: '', displayName: '', min: '', max: '', color: '', fillBelowTo: 'lower' } }] })
    expect(written.overrides).toEqual(panel.overrides)
  })
})

describe('time fields read as the panel reads them (review #1)', () => {
  it('accepts a rounded relative time and judges the same rule panelTime reads', () => {
    for (const t of ['5d/d', '2y/y', '1h', 'now-6h', 'now/d']) expect(relativeTimeOk(t), t).toBe(true)
    const p: Panel = { ...base, ext: { timeFrom: '5d/d' } }
    expect(panelTime(p, 10 * 86_400_000, 11 * 86_400_000).fromMs).toBeLessThan(11 * 86_400_000)
    expect(relativeTimeOk('yesterday')).toBe(false)
  })

  it('does not judge a value the panel already holds, and judges one typed now', () => {
    const p: Panel = { ...base, ext: { timeFrom: 'now-5d/d', timeShift: '1w/w' } }
    const saved = panelForm(p)
    expect(panelFormProblems(saved, saved).filter((x) => x.code === 'span')).toEqual([])
    const typed = panelFormProblems({ ...saved, timeShift: '1M/M' }, saved).filter((x) => x.code === 'span')
    expect(typed.map((x) => x.field)).toEqual(['timeShift'])
  })
})

describe('missing values of a number field in a transformed table', () => {
  it('meet the null mapping for null and the NaN mapping for NaN, each in its own cell', () => {
    const special = (match: string, text: string) => ({ type: 'special', options: { match, result: { text } } })
    const p: Panel = { ...base, kind: 'table', fieldDefaults: { mappings: [special('null', 'no data'), special('nan', 'not a number')] } }
    const { rows } = tableOfTables([{ refId: 'A', fields: [{ name: 'v', type: 'number', refId: 'A', values: [null, Number.NaN, 3] }] }], p)
    expect(rows.map((r) => r.cells['field:v'])).toEqual(['no data', 'not a number', '3'])
  })
})
