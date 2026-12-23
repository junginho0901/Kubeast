import { describe, expect, it } from 'vitest'

import type { Spec, Variable } from '../model'
import { applyVariableForm, variableForm, variableProblems } from './draft'
import { autoProblems, blankRule, cleanQuestions, newAutoGrid, ruleProblems, setPanelShow, setQuestions, setRowAuto, setRowQuestions, setRowShow, setRowTab, setRowVariables, setTopAuto, structureProblems, variableNames } from './structureEdit'

const spec = (): Spec => ({
  time: { from: 'now-1h', to: 'now' },
  variables: [{ name: 'env', kind: 'custom', options: [{ text: 'prod', value: 'prod' }] }],
  panels: { a: { kind: 'stat', title: 'A' }, b: { kind: 'stat', title: 'B' } },
  layout: { rows: [{ title: 'one', y: 0, items: [{ panel: 'a', x: 0, y: 1, w: 6, h: 4 }] }, { title: 'two', y: 6 }] },
})
const zone: Variable = { name: 'zone', kind: 'custom', options: [{ text: 'a', value: 'a' }] }

describe('editing the structure on the screen', () => {
  it('holds the author\'s questions as typed and applies them trimmed, the empty ones left out', () => {
    const s = spec()
    const typed = setRowQuestions(setQuestions(s, ['  Is it up? ', '']), 0, ['why\tslow '])
    expect([typed.questions, typed.layout.rows?.[0].questions, s.questions]).toEqual([['  Is it up? ', ''], ['why\tslow '], undefined])
    const applied = cleanQuestions(typed)
    expect([applied.questions, applied.layout.rows?.[0].questions]).toEqual([['Is it up?'], ['why slow']])
    expect(cleanQuestions(setQuestions(s, ['  ']))).toEqual(s)
    expect(cleanQuestions(setQuestions(s, ['up?\u{E0041}\u202e', '\u200b'])).questions).toEqual(['up?'])
    expect(cleanQuestions(setQuestions(s, ['u\u200bp\u2060?\u{E0100}', '\u3164', '\u200d', '\u2764\ufe0f up?'])).questions).toEqual(['up?', '\u2764\ufe0f up?'])
    expect(setRowQuestions(typed, 0, []).layout.rows?.[0].questions).toBeUndefined()
  })

  it('turns a row into a tab, sets an auto grid and a show rule, each on a copy', () => {
    const s = spec()
    const tab = setRowTab(s, 0, true)
    expect([tab.layout.rows?.[0].tab, s.layout.rows?.[0].tab]).toEqual([true, undefined])
    expect(setRowTab(tab, 0, false).layout.rows?.[0].tab).toBeUndefined()
    expect(setRowAuto(s, 1, newAutoGrid()).layout.rows?.[1].auto).toEqual({ maxColumns: 3, columnWidthMode: 'standard', rowHeightMode: 'standard' })
    expect(setTopAuto(s, newAutoGrid()).layout.auto?.maxColumns).toBe(3)
    expect(setTopAuto(setTopAuto(s, newAutoGrid()), undefined).layout.auto).toBeUndefined()
    const rule = blankRule(variableNames(s))
    expect(rule.conditions[0]).toMatchObject({ kind: 'variable', variable: 'env' })
    expect(setRowShow(s, 0, rule).layout.rows?.[0].show).toEqual(rule)
    expect(setPanelShow(s, 'a', rule).panels.a.show).toEqual(rule)
    expect(setPanelShow(setPanelShow(s, 'a', rule), 'a', undefined).panels.a.show).toBeUndefined()
    expect(s.panels.a.show).toBeUndefined()
  })

  it('checks what the service refuses: a rule on a variable that is not there, a bad pattern or duration, a custom size without pixels', () => {
    const names = ['env']
    expect(ruleProblems({ conditions: [] }, names)).toEqual([{ at: -1, code: 'none' }])
    expect(ruleProblems({ conditions: [{ kind: 'variable', variable: 'nope', operator: 'equals', value: 'x' }] }, names)).toEqual([{ at: 0, code: 'variable' }])
    expect(ruleProblems({ conditions: [{ kind: 'variable', variable: 'env', operator: 'matches', value: '(' }] }, names)).toEqual([{ at: 0, code: 'pattern' }])
    expect(ruleProblems({ conditions: [{ kind: 'timeRangeSize', value: '6 hours' }] }, names)).toEqual([{ at: 0, code: 'duration' }])
    expect(ruleProblems({ conditions: [{ kind: 'timeRangeSize', value: '6h' }, { kind: 'data', hasData: true }] }, names)).toEqual([])
    expect(autoProblems({ maxColumns: 13 })).toEqual(['columns'])
    expect(autoProblems({ columnWidthMode: 'custom' })).toEqual(['width'])
    expect(autoProblems({ rowHeightMode: 'custom', rowHeight: 200, maxColumns: 4 })).toEqual([])
  })

  it('gives a row its own variables, whose names no other variable of the dashboard takes', () => {
    const s = setRowVariables(spec(), 0, [zone])
    expect(variableNames(s)).toEqual(['env', 'zone'])
    expect(structureProblems(s)).toEqual([])
    // a rule may name a section's variable
    expect(structureProblems(setRowShow(s, 1, { conditions: [{ kind: 'variable', variable: 'zone', operator: 'equals', value: 'a' }] }))).toEqual([])
    const clash = setRowVariables(s, 1, [{ ...zone }])
    expect(structureProblems(clash)).toEqual([{ path: 'variables.zone', code: 'taken' }])
    expect(setRowVariables(s, 0, []).layout.rows?.[0].variables).toBeUndefined()
    const many = setRowVariables(spec(), 0, Array.from({ length: 9 }, (_, i) => ({ name: `v${i}`, kind: 'textbox' })))
    expect(structureProblems(many)).toContainEqual({ path: 'row.0.variables', code: 'tooMany' })
  })
})

describe('a Group by variable', () => {
  it('is written from label names and read back, refusing a name a query could not write after by( )', () => {
    const form = { ...variableForm(), kind: 'groupby', name: 'group', options: 'namespace, pod, app.kubernetes.io/name' }
    expect(variableProblems(form, [])).toContainEqual({ field: 'options', code: 'name' })
    const ok = { ...form, options: 'namespace, pod' }
    expect(variableProblems(ok, [])).toEqual([])
    expect(variableProblems({ ...ok, options: '' }, [])).toContainEqual({ field: 'options', code: 'required' })
    const v = applyVariableForm(undefined, ok)
    expect(v).toMatchObject({ name: 'group', kind: 'groupby', multi: true, options: [{ text: 'namespace', value: 'namespace' }, { text: 'pod', value: 'pod' }] })
    expect(variableForm(v).options).toBe('namespace, pod')
  })
})
