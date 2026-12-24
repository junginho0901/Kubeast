import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { panelForm } from '../edit/draft'
import { RUN_TRANSFORMS } from '../transforms'
import { applyActions, changedKeys, keyOf, REGISTERED, requestBody, withKeys, type EditorDraft, type RequestInput, type ScreenAction } from './assist'

const start = (): EditorDraft => ({
  form: panelForm({ kind: 'table', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }, { refId: 'B', store: 'prometheus', expr: 'down' }], transforms: [{ id: 'merge' }] }),
  place: { section: 0, x: '0', y: '0', w: '6', h: '4' },
  time: { from: 'now-1h', to: 'now' },
})
const set = (transforms: unknown): ScreenAction => ({ id: 'set_transforms', args: { transforms } })
const apply = (transforms: unknown) => applyActions(start(), [set(transforms)], { suggested: [] })

describe('set_transforms', () => {
  it('is registered', () => {
    expect(REGISTERED).toContain('set_transforms')
  })

  it('replaces the list, marks the transforms field and says what changed', () => {
    const r = apply([{ id: 'reduce', options: { reducers: ['max'] } }, { id: 'sortBy', options: { sort: [{ field: 'Max' }] }, apply_to: 'A', disabled: true }])
    expect(r.refused).toEqual([])
    expect(r.changes).toEqual([{ key: 'transforms', before: 'merge', after: 'reduce → (sortBy)' }])
    expect(r.draft.form.transforms.map((t) => t.id)).toEqual(['reduce', 'sortBy'])
    expect(r.draft.form.transforms[1].disabled).toBe(true)
    expect(r.draft.form.transforms[1].ext).toEqual({ filter: { id: 'byRefId', options: 'A' } })
    expect(keyOf(set([]))).toBe('transforms')
  })

  const bad: [string, unknown, string][] = [
    ['an empty list', [], 'bad_args'],
    ['nine steps', Array.from({ length: 9 }, () => ({ id: 'noop' })), 'bad_args'],
    ['an id the console does not run', [{ id: 'runShell' }], 'unknown_transform'],
    ['options that are an array', [{ id: 'reduce', options: [] }], 'bad_args'],
    ['one step over 4 KB', [{ id: 'reduce', options: { text: 'x'.repeat(4100) } }], 'bad_args'],
    ['steps over 16 KB together', Array.from({ length: 5 }, () => ({ id: 'reduce', options: { text: 'x'.repeat(3600) } })), 'bad_args'],
    ['a query letter the panel does not have', [{ id: 'reduce', options: {}, apply_to: 'Z' }], 'bad_args'],
  ]
  it.each(bad)('refuses %s and leaves the draft', (_name, transforms, reason) => {
    const r = apply(transforms)
    expect(r.refused).toEqual([{ id: 'set_transforms', reason }])
    expect(r.changes).toEqual([])
    expect(JSON.stringify(r.draft)).toBe(JSON.stringify(start()))
  })

  it('is left alone while the person changed the field meanwhile', () => {
    const r = applyActions(start(), [set([{ id: 'noop' }])], { suggested: [], skip: new Set(['transforms']) })
    expect(r.refused).toEqual([{ id: 'set_transforms', reason: 'edited_meanwhile' }])
  })

  it('undo puts back the transformations and no other field', () => {
    const before = start()
    const after = apply([{ id: 'noop' }]).draft
    const edited = { ...after, form: { ...after.form, unit: 'bytes' } }
    expect(changedKeys(before, after)).toEqual(new Set(['transforms']))
    const undone = withKeys(edited, before, ['transforms'])
    expect(undone.form.transforms.map((t) => t.id)).toEqual(['merge'])
    expect(undone.form.unit).toBe('bytes')
  })
})

const input = (task: RequestInput['task']): RequestInput => ({
  task, text: 'total by namespace', answers: {}, metrics: [], labels: [], window: null, dashboardId: 'd', tries: 0, lang: 'en', time: { from: 'now-1h', to: 'now' },
  panel: {
    kind: 'table', title: 't', unit: '', queries: [{ refId: 'A', store: 'prometheus', expr: 'up' }], thresholds: [], suggested: [], error: '', empty: false,
    transforms: [{ id: 'reduce', options: { reducers: ['max'] }, disabled: false, applyTo: 'A' }],
    transformInput: [{ ref_id: 'A', fields: [{ name: 'cpu', type: 'number' }] }],
    transformStep: { at: 0, rows_in: 10, rows_out: 2, fields: [{ name: 'Field', type: 'string' }] },
  },
})

describe('what a transformation task sends and is offered', () => {
  it('write_transform is offered set_transforms alone, with the transformations and the table shape', () => {
    const b = requestBody(input('write_transform'))
    expect(b.actions).toEqual(['set_transforms'])
    expect(b.panel.transforms).toEqual([{ id: 'reduce', options: { reducers: ['max'] }, disabled: false, apply_to: 'A' }])
    expect(b.panel.transform_input).toEqual([{ ref_id: 'A', fields: [{ name: 'cpu', type: 'number' }] }])
    expect(b.panel.step).toBeUndefined()
  })

  it('explain_transform is offered no action and carries the step', () => {
    const b = requestBody(input('explain_transform'))
    expect(b.actions).toEqual([])
    expect(b.panel.step).toMatchObject({ at: 0, rows_in: 10, rows_out: 2 })
  })

  it.each(['fix_query', 'write_query', 'adjust'] as const)('%s is not offered set_transforms and sends no transformations', (task) => {
    const b = requestBody(input(task))
    expect(b.actions).not.toContain('set_transforms')
    expect(b.panel.transforms).toBeUndefined()
  })

  it('a step whose options are over 4 KB is sent without them', () => {
    const i = input('write_transform')
    i.panel.transforms = [{ id: 'reduce', options: { text: 'x'.repeat(5000) }, disabled: false, applyTo: '' }]
    expect(requestBody(i).panel.transforms).toEqual([{ id: 'reduce', options: {}, disabled: false }])
  })

  it('the body holds no cell value and no series name', () => {
    const text = JSON.stringify(requestBody(input('explain_transform')))
    expect(text).not.toMatch(/displayName|values/)
  })
})

describe('the ids are the server\'s', () => {
  it('RUN_TRANSFORMS is the ai-service TRANSFORM_IDS', () => {
    const py = readFileSync(resolve(process.cwd(), '../services/ai-service/app/services/ai/screen_assist.py'), 'utf-8')
    const block = /TRANSFORM_IDS = \(([^)]*)\)/.exec(py)?.[1] ?? ''
    const ids = [...block.matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1])
    expect([...ids].sort()).toEqual([...RUN_TRANSFORMS].sort())
  })
})
