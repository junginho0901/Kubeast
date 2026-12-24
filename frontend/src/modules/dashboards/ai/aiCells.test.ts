import { describe, expect, it } from 'vitest'

import cases from './screenActions.cases.json'
import { applyActions, changedKeys, keyOf, requestBody, withKeys, VARIABLE_ACTIONS, type EditorDraft, type RequestInput, type ScreenAction } from './assist'
import { overrideOf } from '../edit/overrides'
import { panelForm } from '../edit/draft'
import { isExpression } from '../expressions'

// The editor's actions of the "AI cells" bundle: a series on the right axis (4-4), the draw options (4-16) and a Math
// expression (8-4). Each is checked again here, fills the draft only, is marked as a field of its own and goes back in one undo.

const start = (extra: Parameters<typeof panelForm>[0] = { kind: 'timeseries', queries: [] }): EditorDraft => ({
  form: panelForm({
    ...extra,
    kind: extra.kind,
    queries: [{ refId: 'A', store: 'prometheus', expr: 'rate(a[5m])' }, { refId: 'B', store: 'prometheus', expr: 'rate(b[5m])' }],
  }),
  place: { section: 0, x: '0', y: '0', w: '6', h: '4' },
  time: { from: 'now-1h', to: 'now' },
})
const run = (d: EditorDraft, ...actions: ScreenAction[]) => applyActions(d, actions, { suggested: [] })

describe('4-4: one series on the right axis', () => {
  const axis = (series: string, side: string): ScreenAction => ({ id: 'set_series_axis', args: { series, side } })

  it('adds an override of the series by name that sets custom.axisPlacement, which the saved panel then holds', () => {
    const r = run(start(), axis('errors', 'right'))
    expect(r.refused).toEqual([])
    expect(r.changes).toEqual([{ key: 'overrides', before: 'errors: auto', after: 'errors: right' }])
    expect(r.draft.form.overrides.map(overrideOf)).toEqual([{ matcher: { kind: 'byName', value: 'errors' }, set: { 'custom.axisPlacement': 'right' } }])
  })

  it('changes the override the series already has and keeps what else it sets', () => {
    const d = start({ kind: 'timeseries', queries: [], overrides: [{ matcher: { kind: 'byName', value: 'errors' }, set: { unit: 's', 'custom.axisPlacement': 'left' } }] })
    const r = run(d, axis('errors', 'right'))
    expect(r.draft.form.overrides).toHaveLength(1)
    expect(overrideOf(r.draft.form.overrides[0]).set).toEqual({ unit: 's', 'custom.axisPlacement': 'right' })
    expect(r.changes[0].before).toBe('errors: left')
  })

  it('is for a time series alone, takes a name and one of two sides, and the undo puts the overrides back', () => {
    expect(run(start({ kind: 'stat', queries: [] }), axis('errors', 'right')).refused).toEqual([{ id: 'set_series_axis', reason: 'bad_args' }])
    expect(run(start(), axis('', 'right')).refused).toHaveLength(1)
    expect(run(start(), axis('errors', 'top')).refused).toHaveLength(1)
    const d = start()
    const r = run(d, axis('errors', 'right'))
    expect(changedKeys(d, r.draft)).toEqual(new Set(['overrides']))
    expect(withKeys(r.draft, d, ['overrides']).form.overrides).toEqual(d.form.overrides)
  })
})

describe('the keys hold only what the actions write', () => {
  it('the person\'s axis label does not take the draw mark away, and the undo of the draw settings leaves it', () => {
    const d = start()
    const r = run(d, { id: 'set_draw_options', args: { fill_opacity: 40 } })
    const edited: EditorDraft = { ...r.draft, form: { ...r.draft.form, custom: { ...r.draft.form.custom, axisLabel: 'req/s' } } }
    expect(changedKeys(r.draft, edited).has('draw')).toBe(false)
    const back = withKeys(edited, d, ['draw'])
    expect(back.form.custom).toEqual({ axisLabel: 'req/s' })
  })

  it('the person\'s unit in the override of a series does not take the axis mark away, and the undo takes the axis out and keeps the unit', () => {
    const d = start()
    const r = run(d, { id: 'set_series_axis', args: { series: 'errors', side: 'right' } })
    const row = r.draft.form.overrides[0]
    const edited: EditorDraft = { ...r.draft, form: { ...r.draft.form, overrides: [{ ...row, unit: 'percent' }] } }
    expect(changedKeys(r.draft, edited).has('overrides')).toBe(false)
    const back = withKeys(edited, d, ['overrides'])
    expect(back.form.overrides).toHaveLength(1)
    expect(overrideOf(back.form.overrides[0]).set).toEqual({ unit: 'percent' })
  })
})

describe('4-16: the draw options', () => {
  const draw = (args: Record<string, unknown>): ScreenAction => ({ id: 'set_draw_options', args })

  it('writes the panel\'s custom settings under the keys the option table reads', () => {
    const r = run(start(), draw({ draw_style: 'bars', line_interpolation: 'smooth', line_width: 2, fill_opacity: 40, show_points: 'never', stacking: 'normal' }))
    expect(r.refused).toEqual([])
    expect(r.draft.form.custom).toEqual({ drawStyle: 'bars', lineInterpolation: 'smooth', lineWidth: 2, fillOpacity: 40, showPoints: 'never', stacking: { mode: 'normal' } })
    expect(r.changes.map((c) => c.key)).toEqual(['draw'])
  })

  it('keeps the settings it was not asked to change, and the stack group of the panel', () => {
    const d = start()
    d.form.custom = { fillOpacity: 10, stacking: { mode: 'none', group: 'B' } }
    const r = run(d, draw({ stacking: 'percent' }))
    expect(r.draft.form.custom).toEqual({ fillOpacity: 10, stacking: { mode: 'percent', group: 'B' } })
  })

  it('refuses a key it does not know, a choice outside the list and a number outside the range, and the undo restores the settings', () => {
    for (const bad of [{}, { draw_style: 'spikes' }, { fill_opacity: 101 }, { fill_opacity: 1.5 }, { line_width: 1 }, { line_width: 2.5 }, { point_size: 3 }, { fill_opacity: 5, colour: 'red' }]) {
      const r = run(start(), draw(bad))
      expect(r.refused, JSON.stringify(bad)).toEqual([{ id: 'set_draw_options', reason: 'bad_args' }])
      expect(r.changes).toEqual([])
    }
    expect(run(start({ kind: 'table', queries: [] }), draw({ fill_opacity: 5 })).refused).toHaveLength(1)
    const d = start()
    const r = run(d, draw({ fill_opacity: 30 }))
    expect(withKeys(r.draft, d, ['draw']).form.custom).toEqual(d.form.custom)
  })
})

describe('8-4: a Math expression over the panel\'s queries', () => {
  const expr = (ref_id: string, expression: string): ScreenAction => ({ id: 'set_expression', args: { ref_id, expression } })

  it('adds a query that is an expression of the expression data source, which the panel works out and sends nothing for', () => {
    const r = run(start(), expr('C', '$A / $B * 100'))
    expect(r.refused).toEqual([])
    const c = r.draft.form.queries.find((q) => q.refId === 'C')
    expect(c).toBeDefined()
    expect(c && isExpression(c)).toBe(true)
    expect(c?.expr).toBeUndefined()
    expect(c?.store).toBeUndefined()
    expect(r.changes).toEqual([{ key: 'expr:C', before: '', after: '$A / $B * 100' }])
  })

  it('changes an expression the panel has, and never takes over a query that reads a store', () => {
    const first = run(start(), expr('C', '$A + $B')).draft
    const again = run(first, expr('C', '$A - $B'))
    expect(again.draft.form.queries.filter((q) => q.refId === 'C')).toHaveLength(1)
    expect((again.draft.form.queries[2].ext as { expression: string }).expression).toBe('$A - $B')
    expect(again.changes[0].before).toBe('$A + $B')
    const over = run(start(), expr('B', '$A * 2'))
    expect(over.refused).toEqual([{ id: 'set_expression', reason: 'bad_args' }])
    expect(over.draft.form.queries[1].expr).toBe('rate(b[5m])')
  })

  it('reads only queries the panel has, not itself, and the undo takes an added expression out again', () => {
    expect(run(start(), expr('C', '$A / $Z')).refused).toEqual([{ id: 'set_expression', reason: 'unknown_query' }])
    expect(run(start(), expr('C', '$C + $A')).refused).toEqual([{ id: 'set_expression', reason: 'bad_args' }])
    const d = start()
    const r = run(d, expr('C', '$A + $B'))
    expect(changedKeys(d, r.draft)).toEqual(new Set(['expr:C']))
    expect(withKeys(r.draft, d, ['expr:C']).form.queries.map((q) => q.refId)).toEqual(['A', 'B'])
    const changed = run(r.draft, expr('C', '$A * $B'))
    expect(withKeys(changed.draft, r.draft, ['expr:C']).form.queries[2]).toEqual(r.draft.form.queries[2])
  })
})

// the cases the server runs too (services/ai-service/tests/test_screen_assist_cells.py): both ends take and refuse the same actions
describe('what the server and this screen both decide', () => {
  const ext = (type: string, expression: string) => ({ datasource: { type: '__expr__', uid: '__expr__' }, type, expression })
  const withExpressions = (): EditorDraft => {
    const d = start()
    d.form.queries = [...d.form.queries, { refId: 'M', ext: ext('math', '$A + $B') }, { refId: 'E', ext: ext('math', '') }, { refId: 'R', ext: ext('reduce', '$A') }]
    return d
  }

  it.each(cases.exprCases)('$action.args.ref_id $action.args.expression: ok $ok $reason', ({ action, ok, reason }) => {
    const r = run(withExpressions(), action as ScreenAction)
    if (ok) expect(r.refused).toEqual([])
    else expect(r.refused).toEqual([{ id: action.id, reason }])
  })

  it.each(cases.kindCases)('a $kind panel: $action.id ok $ok', ({ kind, action, ok, reason }) => {
    const r = run(start({ kind, queries: [] }), action as ScreenAction)
    if (ok) expect(r.refused).toEqual([])
    else expect(r.refused).toEqual([{ id: action.id, reason }])
  })

  it('sends each expression of the panel with its store __expr_<type> and its text, so the model sees the formula and its kind', () => {
    const input = { task: 'adjust', text: '', panel: { kind: 'timeseries', title: '', unit: '', queries: withExpressions().form.queries, thresholds: [], suggested: [], error: '', empty: false }, time: { from: 'now-1h', to: 'now' }, window: null, metrics: [], labels: [], answers: {}, dashboardId: '', tries: 0, lang: 'en' } as unknown as RequestInput
    const sent = (requestBody(input).panel.queries as { ref_id: string; store: string; expr: string }[])
    expect(sent.find((q) => q.ref_id === 'M')).toMatchObject({ store: '__expr_math', expr: '$A + $B' })
    expect(sent.find((q) => q.ref_id === 'R')).toMatchObject({ store: '__expr_reduce', expr: '$A' })
    expect(sent.find((q) => q.ref_id === 'A')).toMatchObject({ store: 'prometheus', expr: 'rate(a[5m])' })
  })

  it('a Reduce is never overwritten with a Math text', () => {
    const d = withExpressions()
    const r = run(d, { id: 'set_expression', args: { ref_id: 'R', expression: '$A / $B * 100' } })
    expect(r.refused).toEqual([{ id: 'set_expression', reason: 'bad_args' }])
    expect((r.draft.form.queries.find((q) => q.refId === 'R')?.ext as { expression: string }).expression).toBe('$A')
  })
})

describe('the keys and the press', () => {
  it('each new action is the field of its own key, so a person\'s edit of that field in the meantime is kept', () => {
    expect(keyOf({ id: 'set_series_axis', args: {} })).toBe('overrides')
    expect(keyOf({ id: 'set_draw_options', args: {} })).toBe('draw')
    expect(keyOf({ id: 'set_expression', args: { ref_id: 'C' } })).toBe('expr:C')
    const d = start()
    const r = applyActions(d, [{ id: 'set_draw_options', args: { fill_opacity: 5 } }], { suggested: [], skip: new Set(['draw']) })
    expect(r.refused).toEqual([{ id: 'set_draw_options', reason: 'edited_meanwhile' }])
  })

  it('the variable draft is the variable form\'s: the panel editor refuses it and is never offered it', () => {
    expect(VARIABLE_ACTIONS).toEqual(['draft_variable'])
    const r = run(start(), { id: 'draft_variable', args: { kind: 'custom', name: 'env', values: ['a'] } })
    expect(r.refused).toEqual([{ id: 'draft_variable', reason: 'not_for_the_editor' }])
    const input = { task: 'adjust', text: 'x', panel: { kind: 'timeseries', title: '', unit: '', queries: [], thresholds: [], suggested: [], error: '', empty: false }, time: { from: 'now-1h', to: 'now' }, window: null, metrics: [], labels: [], answers: {}, dashboardId: '', tries: 0, lang: 'en' } as RequestInput
    expect(requestBody(input).actions).toEqual(expect.arrayContaining(['set_series_axis', 'set_draw_options', 'set_expression']))
    expect(requestBody(input).actions).not.toContain('draft_variable')
    expect(requestBody({ ...input, task: 'draft_variable' }).actions).toEqual(['draft_variable'])
  })

  it('a fix press holds the scrape-target counts it was given (8-6), the other presses none', () => {
    const base = { task: 'fix_query', text: '', panel: { kind: 'timeseries', title: '', unit: '', queries: [], thresholds: [], suggested: [], error: 'x', empty: false, targets: [{ job: 'api', up: 0, down: 2 }] }, time: { from: 'now-1h', to: 'now' }, window: null, metrics: [], labels: [], answers: {}, dashboardId: '', tries: 0, lang: 'en' } as RequestInput
    expect(requestBody(base).panel).toMatchObject({ targets: [{ job: 'api', up: 0, down: 2 }] })
    expect(requestBody({ ...base, task: 'adjust' }).panel).not.toHaveProperty('targets')
    expect(requestBody({ ...base, panel: { ...base.panel, targets: [] } }).panel).not.toHaveProperty('targets')
  })
})
