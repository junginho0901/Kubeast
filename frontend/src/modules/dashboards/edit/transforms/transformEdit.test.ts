import { describe, expect, it } from 'vitest'

import type { Transform } from '../../model'
import { runTransforms, transformResult } from '../../transforms'
import { fieldName, type Table } from '../../transforms/types'
import { applyPanelForm, panelForm, panelFormProblems, type TransformRow } from '../draft'
import {
  addStep, appliesTo, defaultOptions, FORM_IDS, inputOf, moveStep, newRow, notRunReason, organizedOrder, patchOptions, removeStep, setDisabled, setOptionsText,
  stepIO, summaryOf, toTransforms, withAppliesTo,
} from './transformEdit'
import { infoOf, runOf } from './transformInfo'

const table = (): Table => ({
  refId: 'A',
  fields: [
    { name: 'ns', type: 'string', values: ['a', 'b', 'c', 'd'] },
    { name: 'cpu', type: 'number', values: [3, 9, 1, 5] },
    { name: 'mem', type: 'number', values: [10, 20, 30, 40] },
  ],
})

const run = (rows: TransformRow[], input: Table[] = [table()]) => runTransforms(input, toTransforms(rows))
const col = (t: Table | undefined, name: string) => t?.fields.find((f) => fieldName(f) === name)?.values

describe('the list operations', () => {
  const rows = [newRow('reduce'), newRow('sortBy'), newRow('merge')]

  it('add puts a step with its default options at the end', () => {
    const next = addStep(rows, 'organize')
    expect(next.map((r) => r.id)).toEqual(['reduce', 'sortBy', 'merge', 'organize'])
    expect(next[3].disabled).toBe(false)
  })

  it('move swaps with the neighbour and leaves the ends alone', () => {
    expect(moveStep(rows, 1, -1).map((r) => r.id)).toEqual(['sortBy', 'reduce', 'merge'])
    expect(moveStep(rows, 0, -1)).toBe(rows)
    expect(moveStep(rows, 2, 1)).toBe(rows)
  })

  it('remove, disabled and options text change one row', () => {
    expect(removeStep(rows, 1).map((r) => r.id)).toEqual(['reduce', 'merge'])
    expect(setDisabled(rows, 2, true)[2].disabled).toBe(true)
    expect(setOptionsText(rows, 0, '{}')[0].options).toBe('{}')
    expect(rows[0].options).not.toBe('{}')
  })

  it('apply to writes Grafana\'s byRefId filter and a round trip gives all back; other ext keys stay', () => {
    const base: TransformRow = { ...newRow('reduce'), ext: { topic: 'series' } }
    const one = withAppliesTo(base, 'B')
    expect(one.ext).toEqual({ topic: 'series', filter: { id: 'byRefId', options: 'B' } })
    expect(appliesTo(one)).toBe('B')
    const all = withAppliesTo(one, '')
    expect(appliesTo(all)).toBe('')
    expect(all.ext).toEqual({ topic: 'series' })
    expect(withAppliesTo(newRow('merge'), '').ext).toBeUndefined()
  })

  it('an imported pattern is read as it is written', () => {
    expect(appliesTo({ ...newRow('reduce'), ext: { filter: { id: 'byRefId', options: { include: '/A|B/' } } } })).toBe('/A|B/')
  })

  it('the summary names the steps, a switched-off one in brackets', () => {
    expect(summaryOf(setDisabled(rows, 1, true))).toBe('reduce → (sortBy) → merge')
    expect(summaryOf([])).toBe('')
  })
})

describe('the six forms\' default options run in the engine', () => {
  it.each(FORM_IDS)('%s', (id) => {
    const r = run([newRow(id)])
    expect(r.notRun).toEqual([])
    expect(r.ran).toEqual([id])
    expect(defaultOptions(id)).toBeTypeOf('object')
  })
})

describe('Config from query results and Create heatmap start as steps that run', () => {
  const a: Table = { refId: 'A', fields: [{ name: 'Time', type: 'time', values: [0, 1000] }, { name: 'Value', type: 'number', values: [1, 2] }] }
  const b: Table = { refId: 'B', fields: [{ name: 'max', type: 'number', values: [10] }] }
  it('the config step names the last query, so it does not start as not run', () => {
    const r = run([newRow('configFromData', ['A', 'B'])], [a, b])
    expect(r.ran).toEqual(['configFromData'])
    expect(r.tables[0].fields[1].config?.max).toBe(10)
  })
  it('the heatmap step runs on its empty options', () => {
    expect(run([newRow('heatmap')], [a]).ran).toEqual(['heatmap'])
  })
})

describe('what a form writes is what the engine reads', () => {
  it('reduce: Series to rows with two calculations', () => {
    const row = patchOptions(newRow('reduce'), { reducers: ['max', 'min'] })
    const out = run([row]).tables[0]
    expect(col(out, 'Field')).toEqual(['ns', 'cpu', 'mem'])
    expect(col(out, 'Max')?.slice(1)).toEqual([9, 40])
    expect(col(out, 'Min')?.slice(1)).toEqual([1, 10])
  })

  it('reduce: Reduce fields keeps the fields and one row', () => {
    const row = patchOptions(newRow('reduce'), { mode: 'reduceFields', reducers: ['sum'] })
    expect(col(run([row]).tables[0], 'cpu')).toEqual([18])
  })

  it('sortBy: descending puts the largest first', () => {
    const row = patchOptions(newRow('sortBy'), { sort: [{ field: 'cpu', desc: true }] })
    expect(col(run([row]).tables[0], 'cpu')).toEqual([9, 5, 3, 1])
  })

  it('filterByValue: a range condition keeps the rows inside it', () => {
    const row = patchOptions(newRow('filterByValue'), { filters: [{ fieldName: 'cpu', config: { id: 'range', options: { from: '3', to: '5' } } }] })
    expect(col(run([row]).tables[0], 'cpu')).toEqual([3, 5])
  })

  it('organize: a rename sets the shown name, an exclusion drops the field', () => {
    const row = patchOptions(newRow('organize'), { renameByName: { cpu: 'CPU cores' }, excludeByName: { mem: true } })
    const out = run([row]).tables[0]
    expect(out.fields.map(fieldName)).toEqual(['ns', 'CPU cores'])
    expect(out.fields[1].displayName).toBe('CPU cores')
  })

  it('organize: the order the form shows follows indexByName, the rest after', () => {
    expect(organizedOrder(['ns', 'cpu', 'mem'], { mem: 0 })).toEqual(['mem', 'ns', 'cpu'])
    const row = patchOptions(newRow('organize'), { indexByName: { mem: 0, ns: 1, cpu: 2 } })
    expect(run([row]).tables[0].fields.map((f) => f.name)).toEqual(['mem', 'ns', 'cpu'])
  })

  it('calculateField: a binary operation with a fixed number', () => {
    const row = patchOptions(newRow('calculateField'), {
      mode: 'binary', alias: 'double',
      binary: { left: { matcher: { id: 'byName', options: 'cpu' } }, operator: '*', right: { fixed: '2' } },
    })
    expect(col(run([row]).tables[0], 'double')).toEqual([6, 18, 2, 10])
  })

  it('merge has no options and still runs', () => {
    const out = run([newRow('merge')], [table(), { refId: 'B', fields: [{ name: 'ns', type: 'string', values: ['a'] }, { name: 'x', type: 'number', values: [1] }] }])
    expect(out.notRun).toEqual([])
  })

  it('a form leaves the keys it does not know', () => {
    const row = patchOptions({ ...newRow('sortBy'), options: JSON.stringify({ sort: [], custom: { keep: 1 } }) }, { sort: [{ field: 'ns' }] })
    expect(JSON.parse(row.options)).toEqual({ sort: [{ field: 'ns' }], custom: { keep: 1 } })
  })

  it('an undefined patch value takes the key out; text that is not an object is left as it is', () => {
    expect(JSON.parse(patchOptions(newRow('reduce'), { mode: undefined }).options).mode).toBeUndefined()
    const broken: TransformRow = { id: 'reduce', options: '{', disabled: false }
    expect(patchOptions(broken, { mode: 'x' })).toBe(broken)
  })
})

describe('before and after', () => {
  const rows = [patchOptions(newRow('sortBy'), { sort: [{ field: 'cpu' }] }), setDisabled([newRow('reduce')], 0, true)[0], patchOptions(newRow('reduce'), { reducers: ['max'] })]

  it('a switched-off step keeps its place and the others see the step before that ran', () => {
    const r = run(rows)
    expect(r.steps.map((s) => s.at)).toEqual([0, 2])
    expect(r.input).toHaveLength(1)
    const first = stepIO(r, 0)
    expect(first?.before).toBe(r.input)
    const last = stepIO(r, 2)
    expect(last?.before).toBe(r.steps[0].tables)
    expect(last?.rowsIn).toBe(4)
    expect(stepIO(r, 1)).toBeNull()
    expect(inputOf(r, 1)).toBe(r.steps[0].tables)
  })

  it('a step that did not run says why', () => {
    expect(notRunReason({ ...newRow('reduce'), disabled: true })).toBe('off')
    expect(notRunReason(newRow('noSuchStep'))).toBe('unsupported')
    expect(notRunReason(newRow('formatTime'))).toBe('cannot')
  })

  it('the engine gives the same tables with a step switched off as without it', () => {
    const list: Transform[] = [{ id: 'sortBy', options: { sort: [{ field: 'cpu' }] } }, { id: 'reduce', options: { reducers: ['max'] }, disabled: true }]
    expect(runTransforms([table()], list).tables).toEqual(runTransforms([table()], [list[0]]).tables)
  })
})

describe('the AI is told names and types only', () => {
  it('the info holds no cell value and no display name', () => {
    const t = table()
    t.fields[1].displayName = 'cpu{pod="secret-pod"}'
    const r = run([patchOptions(newRow('sortBy'), { sort: [{ field: 'cpu' }] })], [t])
    const info = JSON.stringify(infoOf(r, 0))
    expect(info).not.toContain('secret-pod')
    expect(info).not.toContain('"a"')
    expect(info).toContain('"name":"cpu"')
    expect(infoOf(null)).toEqual({ input: [] })
    expect(infoOf(r, 0).step?.rows_in).toBe(4)
  })

  it('runOf makes no run without an answer', () => {
    expect(runOf(null, [newRow('merge')], 'table', [])).toBeNull()
  })
})

describe('the transformations in the draft', () => {
  const panel = { kind: 'table', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], transforms: [{ id: 'sortBy', options: { z: 1, a: 2 } }] }

  it('a panel with none comes back as the same object and gets no key', () => {
    const p = { kind: 'table', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] }
    expect(applyPanelForm(p, panelForm(p))).toBe(p)
    const f = panelForm(p)
    f.title = 'x'
    expect('transforms' in applyPanelForm(p, f)).toBe(false)
  })

  it('an unchanged row keeps the saved object in its key order', () => {
    const f = panelForm(panel)
    f.title = 'changed'
    const out = applyPanelForm(panel, f)
    expect(Object.keys(out.transforms?.[0].options as object)).toEqual(['z', 'a'])
  })

  it('options that are not a JSON object are a problem of the form', () => {
    const f = panelForm(panel)
    f.transforms[0].options = '{'
    expect(panelFormProblems(f)).toContainEqual({ field: 'transforms.0.options', code: 'json' })
    f.transforms[0].options = '[]'
    expect(panelFormProblems(f)).toContainEqual({ field: 'transforms.0.options', code: 'json' })
  })

  it('a changed row, a switched-off row and an apply-to are written', () => {
    const f = panelForm(panel)
    f.transforms = [...f.transforms, withAppliesTo(setDisabled([newRow('merge')], 0, true)[0], 'A')]
    const out = applyPanelForm(panel, f)
    expect(out.transforms?.[1]).toEqual({ id: 'merge', options: {}, disabled: true, ext: { filter: { id: 'byRefId', options: 'A' } } })
  })

  it('removing every row takes the key out', () => {
    const f = panelForm(panel)
    f.transforms = []
    expect('transforms' in applyPanelForm(panel, f)).toBe(false)
  })
})

describe('a change of transformations asks for no read', () => {
  it('the form change leaves the queries the preview was read for as they are', () => {
    const f = panelForm({ kind: 'table', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] })
    const next = { ...f, transforms: addStep(f.transforms, 'sortBy') }
    expect(JSON.stringify(next.queries)).toBe(JSON.stringify(f.queries))
    expect(transformResult({ frames: [] } as never, toTransforms(next.transforms), 'table', next.queries).run).toBeDefined()
  })
})
