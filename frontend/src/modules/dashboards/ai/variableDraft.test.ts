import { describe, expect, it } from 'vitest'

import { applyVariableForm, readOptions, variableForm } from '../edit/draft'
import en from '../locales/en.json'
import ko from '../locales/ko.json'
import { DRAFT_REASONS, applyDraft, draftVariable, undoDraft, type DraftContext } from './variableDraft'

// The AI's draft of a variable (2-9, 7-6, 8-11): it fills the variable form, from the labels and metrics the builder lists.

const ctx: DraftContext = { labels: ['namespace', 'pod'], metrics: ['kube_pod_info'], otherNames: ['env'], isNew: true, nameTyped: false }
const act = (args: Record<string, unknown>) => ({ id: 'draft_variable' as const, args })
const blank = variableForm()

describe('a query variable of one label', () => {
  it('fills the label, the function, the metric and the name, and makes a new one multi with All as the pick does', () => {
    const r = draftVariable(act({ kind: 'query', name: 'ns', label: 'namespace', metric: 'kube_pod_info' }), blank, ctx)
    expect('patch' in r && r.patch).toMatchObject({ kind: 'query', fn: 'label_values', queryLabel: 'namespace', expr: 'kube_pod_info', name: 'ns', multi: true, includeAll: true })
    const form = { ...blank, ...('patch' in r ? r.patch : {}) }
    expect(applyVariableForm(undefined, form)).toMatchObject({ name: 'ns', kind: 'query', query: { fn: 'label_values', label: 'namespace', expr: 'kube_pod_info' } })
  })

  it('takes a label or metric only from the lists the builder holds', () => {
    expect(draftVariable(act({ kind: 'query', name: 'x', label: 'secret' }), blank, ctx)).toEqual({ refused: 'value_not_listed' })
    expect(draftVariable(act({ kind: 'query', name: 'x', label: 'namespace', metric: 'up' }), blank, ctx)).toEqual({ refused: 'value_not_listed' })
    expect(draftVariable(act({ kind: 'query', name: 'x', label: 'namespace' }), blank, { ...ctx, labels: [] })).toEqual({ refused: 'value_not_listed' })
  })
})

describe('a custom variable of values', () => {
  it('writes the values as the custom options, each once', () => {
    const r = draftVariable(act({ kind: 'custom', name: 'tier', values: ['prod', 'dev', 'prod'] }), blank, ctx)
    expect('patch' in r && r.patch).toMatchObject({ kind: 'custom', name: 'tier' })
    expect(readOptions(('patch' in r && r.patch.options) || '').map((o) => o.value)).toEqual(['prod', 'dev'])
  })

  it('refuses no value, too many, a comma and a long one', () => {
    for (const values of [[], Array.from({ length: 51 }, (_, i) => `v${i}`), ['a,b'], ['x'.repeat(65)], [1]]) {
      expect(draftVariable(act({ kind: 'custom', name: 'tier', values }), blank, ctx), JSON.stringify(values).slice(0, 30)).toEqual({ refused: 'bad_args' })
    }
  })
})

describe('what is refused whatever the kind', () => {
  it('a name another variable has, a reserved or malformed name, a cluster and another action', () => {
    expect(draftVariable(act({ kind: 'custom', name: 'env', values: ['a'] }), blank, ctx)).toEqual({ refused: 'name_taken' })
    expect(draftVariable(act({ kind: 'custom', name: '__from', values: ['a'] }), blank, ctx)).toEqual({ refused: 'bad_args' })
    expect(draftVariable(act({ kind: 'custom', name: '1x', values: ['a'] }), blank, ctx)).toEqual({ refused: 'bad_args' })
    expect(draftVariable(act({ kind: 'custom', name: 'x', values: ['a'], cluster: 'prod' }), blank, ctx)).toEqual({ refused: 'names_a_cluster' })
    expect(draftVariable({ id: 'set_unit', args: { unit: 's' } } as never, blank, ctx)).toEqual({ refused: 'not_registered' })
    expect(draftVariable(act({ kind: 'switch', name: 'x' }), blank, ctx)).toEqual({ refused: 'bad_args' })
  })

  it('leaves the form as it was: the draft is a patch the caller applies', () => {
    const before = JSON.stringify(blank)
    draftVariable(act({ kind: 'custom', name: 'tier', values: ['a'] }), blank, ctx)
    expect(JSON.stringify(blank)).toBe(before)
  })
})

// every reason a draft is refused with has its words, in both languages
describe('the words for a refused draft', () => {
  it.each(DRAFT_REASONS)('%s is worded in en and ko', (reason) => {
    for (const catalog of [en, ko]) expect(((catalog as { dashboards: { ai: { cells: { refused: Record<string, string> } } } }).dashboards.ai.cells.refused)[reason], reason).toMatch(/\S/)
  })
})

// 7: the answer comes after the person went on in the form
describe('the draft put in the form as it is when the answer comes', () => {
  const draft = { name: 'ns', kind: 'query', fn: 'label_values', queryLabel: 'namespace', expr: '' } as const
  const pressed = { ...blank }

  it('puts in the fields of the draft and leaves every other field as the person has it now', () => {
    const now = { ...pressed, regex: '/web-.*/', hide: '1' }
    const r = applyDraft(now, pressed, draft)
    expect(r.next).toMatchObject({ ...draft, regex: '/web-.*/', hide: '1' })
    expect(r.kept).toEqual([])
  })

  it('leaves a field of the draft the person changed since the press, and says so', () => {
    const now = { ...pressed, name: 'mine', queryLabel: 'pod' }
    const r = applyDraft(now, pressed, draft)
    expect(r.next).toMatchObject({ name: 'mine', queryLabel: 'pod', kind: 'query', fn: 'label_values' })
    expect(r.kept.sort()).toEqual(['name', 'queryLabel'])
    expect(r.applied.map((a) => a.key)).not.toContain('name')
  })

  it('is undone field by field: a field the person changed after the draft stays theirs, and what they typed elsewhere stays', () => {
    const r = applyDraft(pressed, pressed, draft)
    const later = { ...r.next, regex: '/api-.*/', name: 'renamed' }
    const back = undoDraft(later, r.applied)
    expect(back.regex).toBe('/api-.*/')
    expect(back.name).toBe('renamed')
    expect(back.queryLabel).toBe(pressed.queryLabel)
    expect(undoDraft(r.next, r.applied)).toEqual(pressed)
  })
})
