import { createElement } from 'react'
import { renderToStaticMarkup } from '@/testing/renderMarkup'
import { describe, expect, it, vi } from 'vitest'

import { labelPick, mappingRows, mappingsOf, nameOfLabel, variableForm, variableProblems } from './draft'
import { tagsOf } from './formText'
import { Segmented, Toggle } from './controls'
import { editLayer, panelEditLayer } from '../screenLayers'

// The parts of the full-screen editor that carry a rule: mappings as table rows, a variable named for its label, tags as
// chips, the switches that replace the native controls, and the layer the AI reads (no values, no secrets).

describe('value mappings as rows', () => {
  const stored = [
    { type: 'value', options: { '0': { text: 'Down', color: 'red', index: 0 }, '1': { text: 'Up', index: 1 } } },
    { type: 'range', options: { from: 10, to: 20, result: { text: 'Mid' } } },
    { type: 'special', options: { match: 'null', result: { text: 'n/a' } } },
  ]

  it('reads every kind into one row each', () => {
    expect(mappingRows(stored).map((r) => [r.kind, r.from, r.to, r.text, r.color])).toEqual([
      ['value', '0', '', 'Down', 'red'],
      ['value', '1', '', 'Up', ''],
      ['range', '10', '20', 'Mid', ''],
      ['null', '', '', 'n/a', ''],
    ])
  })

  it('writes the rows back as the same mappings, and keeps one it does not edit', () => {
    const foreign = { type: 'special', options: { match: 'other', result: { text: 'X' } } }
    const out = mappingsOf([foreign, ...stored], mappingRows(stored))
    expect(out[0]).toEqual(foreign)
    expect(mappingRows(out.slice(0) as unknown[])).toEqual(mappingRows(stored))
  })

  it('writes an open range end as null', () => {
    const out = mappingsOf(undefined, [{ kind: 'range', from: '5', to: '', text: 'High', color: '' }]) as { options: { from: unknown; to: unknown } }[]
    expect(out[0].options).toMatchObject({ from: 5, to: null })
  })
})

describe('a variable made by picking a label', () => {
  it('is named for the label and starts with All on', () => {
    expect(nameOfLabel('kubernetes.io/hostname')).toBe('kubernetes_io_hostname')
    expect(nameOfLabel('9lives')).toBe('_9lives')
    const blank = variableForm()
    const v = { ...blank, ...labelPick(blank, 'namespace', { isNew: true, nameTyped: false }) }
    expect(v).toMatchObject({ name: 'namespace', fn: 'label_values', queryLabel: 'namespace', multi: true, includeAll: true, expr: '' })
    expect(variableProblems(v, [])).toEqual([])
  })

  it('keeps a name the person typed, and turns on All and several values only for the first pick of a new variable', () => {
    const blank = variableForm()
    expect(labelPick(blank, 'pod', { isNew: true, nameTyped: true })).toEqual({ queryLabel: 'pod', multi: true, includeAll: true })
    expect(labelPick({ ...blank, queryLabel: 'pod' }, 'node', { isNew: true, nameTyped: false })).toEqual({ queryLabel: 'node', name: 'node' })
    expect(labelPick(blank, 'pod', { isNew: false, nameTyped: false })).toEqual({ queryLabel: 'pod', name: 'pod' })
    // a label no name can be made of leaves the name alone
    expect(labelPick(blank, '', { isNew: false, nameTyped: false })).toEqual({ queryLabel: '' })
  })

  it('has one field to type at most: the name, and only when it clashes', () => {
    const blank = variableForm()
    expect(variableProblems({ ...blank, ...labelPick(blank, 'namespace', { isNew: true, nameTyped: false }) }, ['namespace'])).toEqual([{ field: 'name', code: 'taken' }])
  })
})

describe('tags', () => {
  it('splits on commas and drops blanks', () => {
    expect(tagsOf('a, b ,, c')).toEqual(['a', 'b', 'c'])
    expect(tagsOf('')).toEqual([])
  })
})

describe('the switches', () => {
  it('draws a toggle as a switch with its state', () => {
    const html = renderToStaticMarkup(createElement(Toggle, { on: true, onChange: vi.fn(), testId: 't', children: 'Hide' }))
    expect(html).toContain('role="switch"')
    expect(html).toContain('aria-checked="true"')
  })

  it('draws a segmented choice as pressed buttons in a group, with no radio input', () => {
    const html = renderToStaticMarkup(createElement(Segmented, { value: 'b', onChange: vi.fn(), label: 'Mode', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }))
    expect(html).toContain('role="group"')
    expect(html).toContain('aria-label="Mode"')
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1)
    expect(html).not.toContain('type="radio"')
  })
})

describe("the editor's layer for the AI", () => {
  it('names the kind, the stores and the suggested kinds, and holds no value', () => {
    const layer = panelEditLayer({ isNew: true, kind: 'timeseries', suggested: ['stat', 'gauge'], queries: [{ ref_id: 'A', store: 'prometheus', builder: { metric: 'up' } }], stale: true })
    // the edit page holds the 'base' layer and the snapshot keeps one: the editor is the window over it
    expect(layer.source).toBe('PanelEditor')
    expect(editLayer({ isNew: false, id: 'd', title: 'T', cluster: 'c', version: 1, dirty: false, tab: 'layout', panels: [], variables: 0 }).source).toBe('base')
    expect(layer.summary).toContain('new panel')
    expect(layer.summary).toContain('prometheus')
    expect(layer.summary).toContain('suggested kinds: stat, gauge')
    expect(layer.summary).toContain('older than the queries')
    expect(layer.data).toMatchObject({ screen: 'dashboard_panel_edit', new: true, suggested_kinds: ['stat', 'gauge'], preview_stale: true })
  })

  it('holds no value: the data has these keys and no others, and nothing in it is a list of numbers', () => {
    const layer = panelEditLayer({
      isNew: false, kind: 'stat', suggested: ['gauge'], queries: [{ ref_id: 'A', store: 'prometheus', builder: { metric: 'up' } }],
      shape: { data: 'numbers', series: 1, instant: true, points: 1, many: false, binary: true }, auto: { unit: 'bytes', title: 'Up' }, stale: false,
    })
    expect(Object.keys(layer.data as object).sort()).toEqual(['auto', 'kind', 'new', 'preview_stale', 'queries', 'result_shape', 'screen', 'suggested_kinds'])
    const lists: unknown[][] = []
    JSON.stringify(layer, (_k, v) => { if (Array.isArray(v)) lists.push(v); return v })
    expect(lists.filter((l) => l.some((x) => typeof x === 'number'))).toEqual([])
  })
})
