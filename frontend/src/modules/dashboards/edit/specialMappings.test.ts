import { describe, expect, it } from 'vitest'

import { mapValue } from '../format'
import type { Panel } from '../model'
import { mappedCell, tableOf } from '../panels/table'
import { applyPanelForm, mappingRows, mappingsOf, panelForm } from './draft'

// PS-K9: the special values true, false and empty are rows of the table, and a mapping (these and regex) reaches a text cell.

const special = (match: string, text: string) => ({ type: 'special', options: { match, result: { text } } })

describe('special value rows', () => {
  it('reads true, false and empty as rows and writes them back where they stood', () => {
    const original = [special('empty', 'none'), { type: 'regex', options: { pattern: '^a', result: { text: 'A' } } }, special('true', 'yes'), special('false', 'no')]
    const rows = mappingRows(original)
    expect(rows.map((r) => r.kind)).toEqual(['empty', 'regex', 'true', 'false'])
    expect(mappingsOf(original, rows)).toEqual(original)
  })

  it('a new row of each kind is written as a special mapping', () => {
    const rows = [
      { kind: 'true' as const, from: '', to: '', text: 'yes', color: '' },
      { kind: 'false' as const, from: '', to: '', text: 'no', color: 'state-crit' },
      { kind: 'empty' as const, from: '', to: '', text: 'blank', color: '' },
    ]
    expect(mappingsOf(undefined, rows)).toEqual([
      { type: 'special', options: { match: 'true', result: { text: 'yes' } } },
      { type: 'special', options: { match: 'false', result: { text: 'no', color: 'state-crit' } } },
      { type: 'special', options: { match: 'empty', result: { text: 'blank' } } },
    ])
  })

  it('a panel with such a row opens untouched and applies a row edit', () => {
    const p: Panel = { kind: 'table', title: 't', queries: [], fieldDefaults: { mappings: [special('true', 'yes')] } }
    expect(applyPanelForm(p, panelForm(p))).toBe(p)
    const f = panelForm(p)
    f.mappings[0] = { ...f.mappings[0], text: 'ja' }
    expect(applyPanelForm(p, f).fieldDefaults?.mappings).toEqual([special('true', 'ja')])
  })
})

describe('mapValue on text, true, false and empty', () => {
  const maps = [special('true', 'yes'), special('false', 'no'), special('empty', 'blank'), special('null', 'gone'), { type: 'regex', options: { pattern: '/^pod-.*/', result: { text: 'P' } } }]
  it('matches each special value', () => {
    expect(mapValue(true, maps)?.text).toBe('yes')
    expect(mapValue(false, maps)?.text).toBe('no')
    expect(mapValue('', maps)?.text).toBe('blank')
    expect(mapValue(null, maps)?.text).toBe('gone')
    expect(mapValue('x', [special('true', 'yes')])).toBeUndefined()
  })
  it('matches a regex against a word and leaves a range to numbers', () => {
    expect(mapValue('pod-1', maps)?.text).toBe('P')
    expect(mapValue('abc', [{ type: 'range', options: { from: 0, to: 9, result: { text: 'R' } } }])).toBeUndefined()
  })
})

describe('a table text cell', () => {
  const panel: Panel = {
    kind: 'table', title: 't', queries: [],
    fieldDefaults: { mappings: [{ type: 'regex', options: { pattern: '/^web.*/', result: { text: 'Web tier' } } }, special('empty', 'no value')] },
  }
  it('takes the mapping text and keeps its own text when none matches', () => {
    expect(mappedCell('web-1', panel, 'web-1')).toBe('Web tier')
    expect(mappedCell('db-1', panel, 'db-1')).toBe('db-1')
    expect(mappedCell('', panel, '')).toBe('no value')
    expect(mappedCell(5, panel, '5')).toBe('5')
    expect(mappedCell('web', undefined, 'web')).toBe('web')
  })
  it('reaches the label columns of the series table', () => {
    const t = tableOf(panel, [{ refId: 'A', name: 'a', labels: { app: 'web-1' }, times: [1], values: [1] }])
    expect(t.rows[0].cells['label:app']).toBe('Web tier')
  })
})
