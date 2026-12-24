import { describe, expect, it } from 'vitest'

import type { Override, Panel } from '../model'
import { fieldFor } from '../panels/common'
import { applyPanelForm, panelForm, panelFormProblems } from './draft'
import { blankOverride, overrideProblems, overridesOf, overrideRows } from './overrides'

const imported: Override[] = [
  { matcher: { kind: 'byName', value: 'errors' }, set: { unit: 'percent', color: { mode: 'fixed', fixedColor: 'red' }, 'custom.lineWidth': 3 } },
  { matcher: { kind: 'byFrameRefID', value: 'Z' }, set: { unit: 's' } },
]

describe('override rows', () => {
  it('read the six settings and the fixed colour as a token, and write nothing back when no row changed', () => {
    const rows = overrideRows(imported)
    expect(rows[0]).toMatchObject({ kind: 'byName', value: 'errors', unit: 'percent', color: 'state-crit' })
    expect(overridesOf(imported, rows)).toBe(imported)
  })

  it('keeps the keys a row does not show and a matcher the rows cannot say', () => {
    const rows = overrideRows(imported)
    rows[0] = { ...rows[0], unit: 'ms', min: '0' }
    const out = overridesOf(imported, rows) as Override[]
    expect(out[0].set).toEqual({ unit: 'ms', min: 0, color: { mode: 'fixed', fixedColor: 'red' }, 'custom.lineWidth': 3 })
    expect(out[1]).toBe(imported[1])
  })

  it('takes a key out when its field is emptied, and a fixed colour when none is chosen', () => {
    const rows = overrideRows(imported)
    rows[0] = { ...rows[0], unit: '', color: '' }
    expect((overridesOf(imported, rows) as Override[])[0].set).toEqual({ 'custom.lineWidth': 3 })
  })

  it('adds a row and removes the key when the last row goes', () => {
    const added = overridesOf(undefined, [{ ...blankOverride(), value: 'a', unit: 'bytes', color: 'series-3' }]) as Override[]
    expect(added).toEqual([{ matcher: { kind: 'byName', value: 'a' }, set: { unit: 'bytes', color: { mode: 'fixed', fixedColor: 'series-3' } } }])
    expect(overridesOf(added, [])).toBeUndefined()
  })

  it('judges the pattern and the numbers', () => {
    const rows = [{ ...blankOverride(), kind: 'byRegexp', value: '(' }, { ...blankOverride(), value: '', min: 'x' }, { ...blankOverride(), value: 'ok', decimals: '2' }]
    expect(overrideProblems(rows)).toEqual([
      { field: 'overrides.0.value', code: 'regexp' },
      { field: 'overrides.1.value', code: 'required' },
      { field: 'overrides.1.min', code: 'number' },
    ])
  })
})

describe('the panel form with overrides', () => {
  const panel: Panel = { kind: 'timeseries', overrides: imported }

  it('writes an edited override into the panel and the drawing reads it', () => {
    const f = panelForm(panel)
    const out = applyPanelForm(panel, { ...f, overrides: f.overrides.map((r, i) => (i === 0 ? { ...r, value: 'errors', unit: 'bytes', color: 'series-4' } : r)) })
    const frame = { refId: 'A', name: 'errors', labels: {}, times: [0], values: [1] }
    const field = fieldFor(out, frame, 0)
    expect(field.unit).toBe('bytes')
    expect(field.token).toBe('series-4')
  })

  it('leaves the panel as the same object when nothing changed, and reports a bad pattern', () => {
    expect(applyPanelForm(panel, panelForm(panel))).toBe(panel)
    const f = panelForm(panel)
    const bad = { ...f, overrides: [{ ...blankOverride(), kind: 'byRegexp', value: '[' }] }
    expect(panelFormProblems(bad).map((p) => `${p.field}:${p.code}`)).toContain('overrides.0.value:regexp')
  })
})
