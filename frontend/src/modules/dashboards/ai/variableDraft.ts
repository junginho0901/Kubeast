// The AI's draft of a variable (S2 2-9, S7 7-6, S8 8-11): the one action `draft_variable` fills the variable form, and only
// the form: a query variable takes a label the builder lists (and a metric it lists), a custom one the values the model
// names. The form is the person's draft; Apply on it and Save of the dashboard are theirs, and one Undo puts the form back.

import { labelPick, writeOptions, type VariableForm } from '../edit/draft'
import { VARIABLE_NAME_PATTERN } from '../model'
import type { ScreenAction } from './assist'

export const MAX_DRAFT_VALUES = 50
export const MAX_DRAFT_VALUE_CHARS = 64
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/
const LABEL = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/

export interface DraftContext {
  // the label names and metric names the form's builder holds: a query draft takes its label and metric from these alone
  labels: readonly string[]
  metrics: readonly string[]
  // the other variables' names, which a draft may not take
  otherNames: readonly string[]
  isNew: boolean
  nameTyped: boolean
}

export type Drafted = { patch: Partial<VariableForm>; summary: string } | { refused: string }

/** What a `draft_variable` action writes into the form, or why it is refused; checked again here as the server checked it. */
export function draftVariable(action: ScreenAction, form: VariableForm, ctx: DraftContext): Drafted {
  const a = action.args
  if (action.id !== 'draft_variable') return { refused: 'not_registered' }
  if ('cluster' in a || 'cluster_id' in a) return { refused: 'names_a_cluster' }
  const name = a.name
  if (typeof name !== 'string' || !VARIABLE_NAME_PATTERN.test(name) || name.startsWith('__')) return { refused: 'bad_args' }
  if (ctx.otherNames.includes(name)) return { refused: 'name_taken' }
  if (a.kind === 'query') {
    const { label, metric } = a
    if (typeof label !== 'string' || !LABEL.test(label) || label.startsWith('__') || (metric !== undefined && typeof metric !== 'string')) return { refused: 'bad_args' }
    if (!ctx.labels.includes(label) || (metric !== undefined && !ctx.metrics.includes(metric))) return { refused: 'value_not_listed' }
    const patch: Partial<VariableForm> = { ...labelPick(form, label, { isNew: ctx.isNew, nameTyped: true }), kind: 'query', fn: 'label_values', name, expr: metric ?? '' }
    return { patch, summary: `${name} = label_values(${metric ? `${metric}, ` : ''}${label})` }
  }
  if (a.kind === 'custom') {
    const values = a.values
    if (!Array.isArray(values) || values.length < 1 || values.length > MAX_DRAFT_VALUES) return { refused: 'bad_args' }
    if (!values.every((v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_DRAFT_VALUE_CHARS && !CONTROL.test(v) && !v.includes(','))) return { refused: 'bad_args' }
    const unique = [...new Set(values as string[])]
    return { patch: { kind: 'custom', name, options: writeOptions(unique.map((v) => ({ text: v, value: v }))) }, summary: `${name}: ${unique.join(', ')}` }
  }
  return { refused: 'bad_args' }
}

type Key = keyof VariableForm

export interface DraftApplied {
  // the form as it is now with the draft's fields put in
  next: VariableForm
  // each field the draft changed, with what it was and what the draft made it
  applied: { key: Key; before: VariableForm[Key]; after: VariableForm[Key] }[]
  // the fields of the draft left alone because the person changed them while the answer was awaited
  kept: Key[]
}

/**
 * The draft put in the form as it is when the answer comes (`cur`), not as it was when the button was pressed (`pressed`): a
 * field the person changed in between is theirs and the draft leaves it, every other field of `cur` stays as it is.
 */
export function applyDraft(cur: VariableForm, pressed: VariableForm, patch: Partial<VariableForm>): DraftApplied {
  const next = { ...cur }
  const applied: DraftApplied['applied'] = []
  const kept: Key[] = []
  for (const key of Object.keys(patch) as Key[]) {
    if (cur[key] !== pressed[key]) { kept.push(key); continue }
    applied.push({ key, before: cur[key], after: patch[key] as VariableForm[Key] })
    ;(next as Record<Key, unknown>)[key] = patch[key]
  }
  return { next, applied, kept }
}

/** The undo of a draft: each field it set goes back to what it was, unless the person changed it since; every other field stays as it is now. */
export function undoDraft(cur: VariableForm, applied: DraftApplied['applied']): VariableForm {
  const next = { ...cur }
  for (const a of applied) if (cur[a.key] === a.after) (next as Record<Key, unknown>)[a.key] = a.before
  return next
}

/** The words for a refused draft (dashboards.ai.cells.refused.<reason>): the codes the server and the screen refuse with. */
export const DRAFT_REASONS = ['not_registered', 'names_a_cluster', 'bad_args', 'name_taken', 'value_not_listed'] as const
