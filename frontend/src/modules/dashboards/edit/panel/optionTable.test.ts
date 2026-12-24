import { describe, expect, it } from 'vitest'

import en from '../../locales/en.json'
import ko from '../../locales/ko.json'
import type { Panel } from '../../model'
import { applyPanelForm, panelForm } from '../draft'
import { CUSTOM_KEY, OPTION_DEFS, optionsFor, readAt, shownValue, valueToWrite, withOption, writeAt } from './optionTable'

const at = (bag: unknown, path: string): unknown => path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], bag)
const edit = (en as { dashboards: { edit: unknown } }).dashboards.edit
const editKo = (ko as { dashboards: { edit: unknown } }).dashboards.edit

describe('the options table', () => {
  it('gives every option a label and every choice a word, in English and in Korean', () => {
    for (const lang of [edit, editKo]) {
      for (const d of OPTION_DEFS) {
        expect(at(lang, `opt.${d.id}`), d.id).toBeTypeOf('string')
        for (const c of d.choices ?? []) expect(at(lang, `optv.${c}`) ?? at(lang, `optv.${c.replace('.', '_')}`), `${d.id}:${c}`).toBeTypeOf('string')
        expect(at(lang, `optGroup.${d.group}`), d.group).toBeTypeOf('string')
      }
    }
  })

  it('names no option twice and every kind the panel editor draws has some', () => {
    expect(new Set(OPTION_DEFS.map((d) => d.id)).size).toBe(OPTION_DEFS.length)
    for (const k of ['timeseries', 'stat', 'gauge', 'bargauge', 'table', 'logs']) expect(optionsFor(k).length, k).toBeGreaterThan(0)
  })

  it('keeps a value Grafana writes under the path the drawing reads it from', () => {
    const grafana = { legend: { showLegend: true, displayMode: 'table', placement: 'right', calcs: ['max'] }, tooltip: { mode: 'single', sort: 'asc', hideZeros: true } }
    expect(readAt(grafana, ['legend', 'displayMode'])).toBe('table')
    expect(readAt(grafana, ['tooltip', 'sort'])).toBe('asc')
    expect(readAt(grafana, ['tooltip', 'nope', 'deeper'])).toBeUndefined()
  })
})

describe('writing an option', () => {
  it('writes nested keys without touching their neighbours and takes a key out with the empty objects above it', () => {
    const one = writeAt({ legend: { placement: 'right' }, other: 1 }, ['legend', 'displayMode'], 'table')
    expect(one).toEqual({ legend: { placement: 'right', displayMode: 'table' }, other: 1 })
    expect(writeAt(one, ['legend', 'displayMode'], undefined)).toEqual({ legend: { placement: 'right' }, other: 1 })
    expect(writeAt({ a: { b: 1 } }, ['a', 'b'], undefined)).toEqual({})
  })

  it('writes nothing for the value the drawing takes anyway', () => {
    const def = OPTION_DEFS.find((d) => d.id === 'draw.stack')!
    expect(valueToWrite(def, 'none')).toBeUndefined()
    expect(valueToWrite(def, 'normal')).toBe('normal')
    const show = OPTION_DEFS.find((d) => d.id === 'legend.show')!
    expect(valueToWrite(show, true)).toBeUndefined()
    expect(valueToWrite(show, false)).toBe(false)
  })

  it('reads a null-join as never, within a gap or always, and writes the gap as a number', () => {
    const def = OPTION_DEFS.find((d) => d.id === 'draw.nulls')!
    expect(shownValue(def, undefined)).toBe('never')
    expect(shownValue(def, true)).toBe('always')
    expect(shownValue(def, 60000)).toBe('gap')
    expect(valueToWrite(def, 'gap', 60000)).toBe(60000)
    expect(valueToWrite(def, 'always')).toBe(true)
    expect(valueToWrite(def, 'never')).toBeUndefined()
  })

  it('keeps a calculation as the one-item list Grafana writes, and a number inside its range', () => {
    const calc = OPTION_DEFS.find((d) => d.id === 'stat.calcs')!
    expect(valueToWrite(calc, 'max')).toEqual(['max'])
    expect(valueToWrite(calc, 'lastNotNull')).toBeUndefined()
    expect(shownValue(calc, ['mean', 'max'])).toBe('mean')
    const width = OPTION_DEFS.find((d) => d.id === 'draw.lineWidth')!
    expect(valueToWrite(width, '9')).toBe(2)
    expect(valueToWrite(width, '')).toBeUndefined()
  })
})

describe('the options in the panel form', () => {
  const panel = { kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], ext: { [CUSTOM_KEY]: { drawStyle: 'bars', fillOpacity: 30 }, other: 1 } } as Panel

  it('writes the draw settings back into the panel ext and keeps the rest of ext', () => {
    const form = panelForm(panel)
    const stack = OPTION_DEFS.find((d) => d.id === 'draw.stack')!
    const next = applyPanelForm(panel, { ...form, ...withOption(form, stack, 'percent')! })
    expect(next.ext).toEqual({ [CUSTOM_KEY]: { drawStyle: 'bars', fillOpacity: 30, stacking: { mode: 'percent' } }, other: 1 })
  })

  it('takes the custom key out of ext once nothing is left in it, and the ext with it', () => {
    const only = { kind: 'timeseries', ext: { [CUSTOM_KEY]: { spanNulls: true } } } as Panel
    const form = panelForm(only)
    const nulls = OPTION_DEFS.find((d) => d.id === 'draw.nulls')!
    const next = applyPanelForm(only, { ...form, ...withOption(form, nulls, undefined)! })
    expect(next.ext).toBeUndefined()
  })

  it('writes options such as the legend into the options text', () => {
    const form = panelForm(panel)
    const mode = OPTION_DEFS.find((d) => d.id === 'legend.mode')!
    const calcs = OPTION_DEFS.find((d) => d.id === 'legend.calcs')!
    const a = withOption(form, mode, 'table')!
    const b = withOption({ ...form, ...a }, calcs, ['max', 'mean'])!
    const next = applyPanelForm(panel, { ...form, ...a, ...b })
    expect(next.options).toEqual({ legend: { displayMode: 'table', calcs: ['max', 'mean'] } })
  })

  it('waits while the options text is not an object, so a typed JSON is not overwritten', () => {
    const form = { ...panelForm(panel), options: '{ not json' }
    const mode = OPTION_DEFS.find((d) => d.id === 'legend.mode')!
    expect(withOption(form, mode, 'table')).toBeNull()
  })

  it('leaves a panel it did not change as the same object', () => {
    expect(applyPanelForm(panel, panelForm(panel))).toBe(panel)
  })
})
