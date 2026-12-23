import { describe, expect, it } from 'vitest'

import { fitTables, INFO_JSON_MAX, requestBody, type InfoTable, type RequestInput } from '../../ai/assist'
import type { Frame } from '../../queries'
import { panelForm, panelFormProblems, type TransformRow } from '../draft'
import { newRow, patchOptions, patternTooCostly, patternsOf, setDisabled } from './transformEdit'
import { infoOf, runOf } from './transformInfo'

const frame = (pod: string, refId = 'A'): Frame => ({ refId, name: `api{namespace="prod",pod="${pod}"}`, labels: { namespace: 'prod', pod }, times: [1, 2, 3], values: [1, 2, 3] })
const answer = (): never => ({ frames: [frame('secret-pod-0'), frame('secret-pod-1')] }) as never

describe('X-1: a pattern the page could run for long is not in a step', () => {
  it('finds the patterns where the engine reads one', () => {
    expect(patternsOf('filterByValue', { filters: [{ config: { id: 'regex', options: { value: 'a' } } }, { config: { id: 'equal', options: { value: 'b' } } }] })).toEqual(['a'])
    expect(patternsOf('reduce', { fields: { pattern: 'x' } })).toEqual(['x'])
    expect(patternsOf('renameByRegex', { regex: 'r' })).toEqual(['r'])
    expect(patternsOf('filterFieldsByName', { include: { pattern: 'i' }, exclude: { pattern: 'e' } })).toEqual(['i', 'e'])
    expect(patternsOf('filterByRefId', { include: 'A' })).toEqual(['A'])
    expect(patternsOf('sortBy', { sort: [] })).toEqual([])
  })

  it.each([
    ['filterByValue', { filters: [{ config: { id: 'regex', options: { value: '^([a-z-]+)+$' } } }] }, true],
    ['reduce', { fields: { options: '(a|a)+' } }, true],
    ['renameByRegex', { regex: 'x'.repeat(257) }, true],
    ['renameByRegex', { regex: '(api|web)-(.*)' }, false],
    ['filterByValue', { filters: [{ config: { id: 'equal', options: { value: '^([a-z-]+)+$' } } }] }, false],
  ])('%s %j is costly: %s', (id, options, costly) => {
    expect(patternTooCostly(id, options)).toBe(costly)
  })
})

describe('X-2: field names the data made are not sent', () => {
  const merge = [newRow('merge')]

  it('after merge, the series names go as field N and are counted', () => {
    const run = runOf(answer(), merge, 'timeseries', [])
    const text = JSON.stringify(infoOf(run, 0, merge))
    expect(text).not.toContain('secret-pod')
    expect(infoOf(run, 0, merge).step?.masked_names).toBeGreaterThan(0)
  })

  it('after transpose, the cell values that became names are not sent', () => {
    const rows = [newRow('transpose')]
    const run = runOf(answer(), rows, 'table', [])
    expect(JSON.stringify(infoOf(run, 0, rows))).not.toContain('secret-pod')
  })

  it('the next step\'s input is held to the same rule', () => {
    const rows = [newRow('merge'), newRow('sortBy')]
    const run = runOf(answer(), rows, 'timeseries', [])
    expect(JSON.stringify(infoOf(run, 1, rows))).not.toContain('secret-pod')
  })

  it('label names, Time and Value go as they are; a name the options wrote goes too', () => {
    const rows = [patchOptions(newRow('organize'), { renameByName: { Value: 'CPU' } })]
    const run = runOf(answer(), rows, 'timeseries', [])
    const info = infoOf(run, 0, rows)
    expect(info.input[0].fields.map((f) => f.name)).toEqual(['Time', 'Value'])
    expect(JSON.stringify(info.step)).toContain('"Time"')
    expect(info.step?.masked_names).toBeUndefined()
  })

  it('a table with no refId is named by its place, not by its series name', () => {
    const f = { ...frame('secret-pod-0'), refId: '' }
    const run = runOf({ frames: [f] } as never, merge, 'timeseries', [])
    expect(infoOf(run, undefined, merge).input[0].ref_id).toBe('1')
  })
})

describe('X-3: what is sent fits what the server takes', () => {
  // json.dumps writes ", " and ": ", which JSON.stringify does not
  const pyLength = (v: unknown): number => {
    if (Array.isArray(v)) return 2 + v.reduce<number>((n, x) => n + pyLength(x), 0) + Math.max(0, v.length - 1) * 2
    if (v && typeof v === 'object') {
      const e = Object.entries(v)
      return 2 + e.reduce((n, [k, x]) => n + JSON.stringify(k).length + 2 + pyLength(x), 0) + Math.max(0, e.length - 1) * 2
    }
    return JSON.stringify(v).length
  }
  const wide = (n: number, cols: number): InfoTable[] => Array.from({ length: n }, (_, i) => ({ ref_id: String.fromCharCode(65 + i), fields: Array.from({ length: cols }, (_x, c) => ({ name: `label_name_number_${c}`, type: 'string' })) }))

  it('four queries of thirty label columns fit as they are, and 12 of 50 are cut to the limit', () => {
    expect(fitTables(wide(4, 30))).toEqual(wide(4, 30))
    const cut = fitTables(wide(12, 50))
    expect(JSON.stringify(cut).length).toBeLessThanOrEqual(INFO_JSON_MAX)
    expect(pyLength(cut)).toBeLessThan(16 * 1024)
    expect(cut.some((t) => t.cut)).toBe(true)
    expect(cut.every((t) => t.fields.length > 0)).toBe(true)
  })

  it('the request body holds the cut tables, from the end of each', () => {
    const i: RequestInput = {
      task: 'write_transform', text: '', answers: {}, metrics: [], labels: [], window: null, dashboardId: '', tries: 0, lang: 'en', time: { from: 'now-1h', to: 'now' },
      panel: { kind: 'table', title: '', unit: '', queries: [], thresholds: [], suggested: [], error: '', empty: false, transformInput: wide(12, 50) },
    }
    const input = requestBody(i).panel.transform_input as InfoTable[]
    expect(pyLength(input)).toBeLessThan(16 * 1024)
    expect(input[0].fields[0].name).toBe('label_name_number_0')
  })
})

describe('X-4: a switched-off step keeps its place on the path the screen uses', () => {
  it('runOf gives the steps their places in the whole list', () => {
    const rows: TransformRow[] = [newRow('merge'), setDisabled([newRow('reduce')], 0, true)[0], newRow('sortBy')]
    const run = runOf(answer(), rows, 'table', [])
    expect(run?.steps.map((s) => s.at)).toEqual([0, 2])
  })
})

describe('X-5: a pattern of Reduce that is not a pattern holds Apply back', () => {
  const panel = { kind: 'table', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], transforms: [{ id: 'reduce', options: { reducers: ['max'], fields: { options: '(' } } }] }

  it('a row changed by the person is judged; one left as it was imported is not', () => {
    const saved = panelForm(panel)
    expect(panelFormProblems(saved, saved)).toEqual([])
    const f = panelForm(panel)
    f.transforms[0] = patchOptions(f.transforms[0], { reducers: ['min'] })
    expect(panelFormProblems(f, saved)).toContainEqual({ field: 'transforms.0.options', code: 'regexp' })
    f.transforms[0] = patchOptions(f.transforms[0], { fields: { options: 'pod-.*' } })
    expect(panelFormProblems(f, saved)).toEqual([])
  })

  it('a new row with a bad pattern is judged', () => {
    const saved = panelForm({ kind: 'table', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] })
    const f = panelForm({ kind: 'table', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }] })
    f.transforms = [patchOptions(newRow('reduce'), { fields: { options: '(' } })]
    expect(panelFormProblems(f, saved)).toContainEqual({ field: 'transforms.0.options', code: 'regexp' })
  })
})
