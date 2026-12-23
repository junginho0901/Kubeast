import { describe, expect, it } from 'vitest'

import cases from './screenActions.cases.json'
import { applyActions, carryChanges, changedKeys, mayProposeQueries, readLines, requestBody, withKeys, REGISTERED, MAX_QUERY_TRIES, type EditorDraft, type RequestInput, type ScreenAction } from './assist'
import { panelForm } from '../edit/draft'

// What an AI action may do to the editor's draft, and what a press sends. The cases are the server's too
// (services/ai-service/tests/test_screen_assist.py runs screenActions.cases.json), so both ends drop the same actions.

const start = (): EditorDraft => ({
  form: panelForm({ kind: 'timeseries', queries: [{ refId: 'A', store: 'prometheus', expr: 'rate(cpu[5m' }, { refId: 'B', store: 'prometheus', expr: 'up' }] }),
  place: { section: 0, x: '0', y: '0', w: '6', h: '4' },
  time: { from: 'now-1h', to: 'now' },
})

describe('the actions this screen registers', () => {
  it('are the ones the server knows, no more', () => {
    expect([...REGISTERED]).toEqual(cases.registered)
  })

  it.each(cases.cases)('$action.id: ok $ok $reason', ({ action, ok, reason }) => {
    const r = applyActions(start(), [action as ScreenAction], { suggested: cases.panel.suggested })
    if (ok) {
      expect(r.refused).toEqual([])
      expect(r.changes).toHaveLength(1)
    } else {
      expect(r.refused).toEqual([{ id: action.id, reason }])
      expect(r.changes).toEqual([])
      expect(JSON.stringify(r.draft)).toBe(JSON.stringify(start()))
    }
  })
})

describe('applying actions to the draft', () => {
  it('fills the query, unit, thresholds, size and range and says each change with its first "before"', () => {
    const actions: ScreenAction[] = [
      { id: 'set_query', args: { ref_id: 'A', expr: 'rate(cpu[5m])' } },
      { id: 'set_query', args: { ref_id: 'A', expr: 'sum(rate(cpu[5m]))' } },
      { id: 'set_unit', args: { unit: 'percent' } },
      { id: 'set_thresholds', args: { steps: [{ color: 'state-ok' }, { value: 90, color: 'state-crit' }] } },
      { id: 'set_size', args: { w: 12, h: 8 } },
      { id: 'set_time_range', args: { from: 'now-6h', to: 'now' } },
    ]
    const r = applyActions(start(), actions, { suggested: [] })
    expect(r.refused).toEqual([])
    expect(r.draft.form.queries[0].expr).toBe('sum(rate(cpu[5m]))')
    expect(r.draft.form.queries[1].expr).toBe('up')
    expect(r.draft.form.unit).toBe('percent')
    expect(r.draft.form.thresholds).toBe(true)
    expect(r.draft.form.steps).toEqual([{ value: '', color: 'state-ok' }, { value: '90', color: 'state-crit' }])
    expect(r.draft.place).toMatchObject({ w: '12', h: '8' })
    expect(r.draft.time).toEqual({ from: 'now-6h', to: 'now' })
    expect(r.changes.map((c) => c.key)).toEqual(['query:A', 'unit', 'thresholds', 'size', 'time'])
    expect(r.changes[0]).toEqual({ key: 'query:A', before: 'rate(cpu[5m', after: 'sum(rate(cpu[5m]))' })
  })

  it('does not touch the draft it was given: one undo is the draft before', () => {
    const before = start()
    const copy = JSON.stringify(before)
    applyActions(before, [{ id: 'set_unit', args: { unit: 's' } }], { suggested: [] })
    expect(JSON.stringify(before)).toBe(copy)
  })

  it('keeps going past a refused action, and refuses an action that names a cluster at all', () => {
    const r = applyActions(start(), [{ id: 'set_unit', args: { unit: 'bytes', cluster: 'prod' } }, { id: 'set_unit', args: { unit: 'bytes' } }], { suggested: [] })
    expect(r.refused).toEqual([{ id: 'set_unit', reason: 'names_a_cluster' }])
    expect(r.draft.form.unit).toBe('bytes')
  })

  it('never saves: it takes a draft and returns a draft, and the panel text kind is not one the AI may choose', () => {
    expect(applyActions(start(), [{ id: 'set_kind', args: { kind: 'text' } }], { suggested: [] }).refused).toEqual([{ id: 'set_kind', reason: 'bad_args' }])
  })

  it('leaves a field the person changed while the answer was awaited, and applies the others', () => {
    const r = applyActions(start(), [{ id: 'set_unit', args: { unit: 'bytes' } }, { id: 'set_size', args: { w: 12, h: 8 } }], { suggested: [], skip: new Set(['unit']) })
    expect(r.refused).toEqual([{ id: 'set_unit', reason: 'edited_meanwhile' }])
    expect(r.draft.form.unit).toBe('')
    expect(r.draft.place).toMatchObject({ w: '12', h: '8' })
  })
})

describe('which fields differ and which the AI puts back', () => {
  it('names the fields two drafts differ in, and nothing else', () => {
    const a = start()
    const b: EditorDraft = { ...a, form: { ...a.form, title: 'Renamed', unit: 's', queries: a.form.queries.map((q) => (q.refId === 'B' ? { ...q, expr: 'down' } : q)) }, place: { ...a.place, h: '9' } }
    expect([...changedKeys(a, b)].sort()).toEqual(['query:B', 'size', 'unit'])
    expect(changedKeys(a, a).size).toBe(0)
  })

  it('puts back the named fields alone: the title, the person typed meanwhile, stays', () => {
    const a = start()
    const ai = applyActions(a, [{ id: 'set_unit', args: { unit: 'bytes' } }, { id: 'set_size', args: { w: 12, h: 8 } }], { suggested: [] }).draft
    const typed: EditorDraft = { ...ai, form: { ...ai.form, title: 'Mine' } }
    const undone = withKeys(typed, a, ['unit'])
    expect(undone.form.unit).toBe('')
    expect(undone.form.title).toBe('Mine')
    expect(undone.place).toMatchObject({ w: '12', h: '8' })
  })

  it('carries the AI changes to the Save dialog: the first "before" stays, the person\'s own field drops out, the time range is not saved', () => {
    const first = [{ key: 'unit', before: '', after: 'bytes' }, { key: 'kind', before: 'timeseries', after: 'stat' }, { key: 'time', before: 'a', after: 'b' }]
    const kept = carryChanges([], first, [])
    expect(kept.map((c) => c.key)).toEqual(['unit', 'kind'])
    const again = carryChanges(kept, [{ key: 'unit', before: 'bytes', after: 'MiB' }], ['kind'])
    expect(again).toEqual([{ key: 'unit', before: '', after: 'MiB' }])
  })
})

describe('the request of a press', () => {
  const input = (over: Partial<RequestInput> = {}): RequestInput => ({
    task: 'fix_query', text: 'x'.repeat(2000), answers: {}, metrics: Array.from({ length: 300 }, (_, i) => `m${i}`), labels: Array.from({ length: 150 }, (_, i) => `l${i}`), window: { start: 1, end: 100, step: 10 },
    dashboardId: 'd1', tries: 1, lang: 'en', time: { from: 'now-1h', to: 'now' },
    panel: { kind: 'timeseries', title: 'CPU', unit: '', queries: [{ refId: 'A', expr: 'up' }], thresholds: [], suggested: ['stat'], error: 'e'.repeat(900), empty: false },
    ...over,
  })

  it('carries names, queries and states, cut to their limits, and never a cluster', () => {
    const b = requestBody(input())
    expect(JSON.stringify(b)).not.toMatch(/cluster/)
    expect(b.text).toHaveLength(1000)
    expect(b.metrics).toHaveLength(200)
    expect(b.panel.error).toHaveLength(600)
    expect(b.panel.queries).toEqual([{ ref_id: 'A', store: 'prometheus', expr: 'up', hidden: false }])
    // the transformations are set by their own task alone
    expect(b.actions).toEqual(REGISTERED.filter((id) => id !== 'set_transforms' && id !== 'add_filter' && id !== 'set_variable' && id !== 'draft_variable'))
  })

  it('carries the store a query reads (source) only when it is set', () => {
    const b = requestBody(input({ panel: { ...input().panel, queries: [{ refId: 'A', expr: 'up', source: 'second' }, { refId: 'B', expr: 'up' }] } }))
    expect(b.panel.queries).toEqual([
      { ref_id: 'A', store: 'prometheus', expr: 'up', hidden: false, source: 'second' },
      { ref_id: 'B', store: 'prometheus', expr: 'up', hidden: false },
    ])
  })

  it('offers no action for an explanation', () => {
    expect(requestBody(input({ task: 'explain_panel' })).actions).toEqual([])
  })

  it('sends the label names of the query, at most 100, which the server and the eval cases read as names', () => {
    expect(requestBody(input()).labels).toHaveLength(100)
  })

  it('offers no set_query to any task once the queries were tried three times', () => {
    for (const task of ['fix_query', 'write_query', 'adjust'] as const) {
      expect(requestBody(input({ task, tries: 3 })).actions).not.toContain('set_query')
      expect(requestBody(input({ task, tries: 3 })).actions).toContain('set_unit')
      expect(requestBody(input({ task, tries: 2 })).actions).toContain('set_query')
    }
  })

  it('stops asking for query proposals at the third applied one', () => {
    expect(MAX_QUERY_TRIES).toBe(3)
    expect([0, 1, 2, 3].map(mayProposeQueries)).toEqual([true, true, true, false])
  })
})

describe('what the server read for an explanation, shown under it', () => {
  it('lists the numbers per query, the failed reads and the queries it did not read', () => {
    const r = readLines({
      reads: 4,
      queries: [{ ref_id: 'A', series_total: 2, series_not_told: 0, series: [{ series: 'pod=x', last: 5, min: 1, max: 9, trend: 'up' }] }],
      notes: ['B: the read failed'],
      not_read_over_the_limit: ['E'],
      not_read_other_store_or_hidden: ['F'],
    })
    expect(r?.numbers).toEqual(['A: 2 · pod=x 5 (1–9, up)'])
    expect(r?.notes).toEqual(['B: the read failed'])
    expect(r?.limit).toEqual(['E'])
    expect(r?.other).toEqual(['F'])
  })
  it('is nothing when the server sent no summary, and empty lists for a bare one', () => {
    expect(readLines(undefined)).toBeNull()
    expect(readLines({ reads: 0 })).toEqual({ numbers: [], notes: [], limit: [], other: [] })
  })
})
