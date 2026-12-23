// The AI help on the dashboard's view, the screen's side of "add a filter" and "pick a variable" (S3 3-2, 12-09 7-8): the
// two actions this screen registers for the task `adjust_view`, the check each passes again here (the server checked it
// too), and the request a press sends. Pure: the hook (useViewActions) and the bar (ViewActionsBar) draw it.
//
// The actions go through the same functions a click on a value's menu does (adhoc.ts setFilter, the page's chooseVariable),
// at once and without a card: they change the address of this view only, which saves nothing. One undo puts the whole
// batch back. A value is taken from the choices of the variables on the bar and from nowhere else.

import { ADHOC_VALUE_MAX, formatUrlFilter, sameFilter, setFilter, type AdhocFilter } from '../adhoc'
import type { VariableTarget } from '../panels/valueFilters'
import { PLACEHOLDER, VIEW_ACTIONS, type ScreenAction } from './assist'
import type { ViewWrite } from './viewParams'

// The most choices of one variable, and variables, a press tells the server (its own limits)
export const MAX_VIEW_OPTIONS = 200
export const MAX_VIEW_VARIABLES = 20
// the characters of the variables a press may send: the server's whole request is 64 KiB, and the words, labels and filters need room
export const VIEW_BUDGET = 48_000

/** What the view lets the AI change: the filters in effect (the viewer's own, or the ad hoc variable's given ones), the base filters it cannot take off, and the choice variables. */
export interface ViewScreen {
  filters: AdhocFilter[]
  base: AdhocFilter[]
  targets: VariableTarget[]
}

/** One change, in words: a filter turned on, or a variable's value before and after. */
export type ViewChange =
  | { kind: 'filter'; key: string; operator: string; value: string }
  | { kind: 'variable'; name: string; before: string[]; after: string[] }

export interface ViewApplied {
  filters: AdhocFilter[]
  variables: { name: string; before: string[]; after: string[] }[]
  changes: ViewChange[]
  // the filters the answer turned on, and the ones it took out (the opposite of a filter it added): what an undo has to know
  added: AdhocFilter[]
  removed: AdhocFilter[]
  refused: { id: string; reason: string }[]
}

const inList = (list: string[], v: unknown): v is string => typeof v === 'string' && list.includes(v)
const labelChoices = (targets: VariableTarget[], label: string): string[] => [...new Set(targets.filter((t) => t.label === label).flatMap((t) => t.options))]

/** The actions of an answer applied to the view's state, in order; each is checked again, and one that fails leaves the state as it was.
 *  `skip`: variables the person changed while the answer was awaited, which no action overwrites. */
export function applyViewActions(screen: ViewScreen, actions: ScreenAction[], opts: { skip?: ReadonlySet<string> } = {}): ViewApplied {
  let filters = screen.filters
  const picked = new Map<string, { before: string[]; after: string[] }>()
  const changes: ViewChange[] = []
  const refused: ViewApplied['refused'] = []
  for (const action of actions) {
    const a = action.args
    const refuse = (reason: string) => refused.push({ id: action.id, reason })
    if (!VIEW_ACTIONS.includes(action.id)) { refuse('not_registered'); continue }
    if ('cluster' in a || 'cluster_id' in a) { refuse('names_a_cluster'); continue }
    if (JSON.stringify(a).match(PLACEHOLDER)) { refuse('holds_a_placeholder'); continue }
    if (action.id === 'add_filter') {
      const { key, op, value } = a
      if (typeof key !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) || key.startsWith('__') || (op !== '=' && op !== '!=') || typeof value !== 'string' || value === '' || value.length > ADHOC_VALUE_MAX) { refuse('bad_args'); continue }
      if (!inList(labelChoices(screen.targets, key), value)) { refuse('value_not_listed'); continue }
      const f: AdhocFilter = { key, operator: op, value }
      const next = setFilter(filters, f, true, screen.base)
      if (!next) { refuse('filter_refused'); continue }
      filters = next
    } else {
      const { name, value } = a
      if (typeof name !== 'string' || typeof value !== 'string' || value === '' || value.length > ADHOC_VALUE_MAX) { refuse('bad_args'); continue }
      const target = screen.targets.find((t) => t.name === name)
      if (!target) { refuse('unknown_variable'); continue }
      if (!target.options.includes(value)) { refuse('value_not_listed'); continue }
      if (opts.skip?.has(name)) { refuse('edited_meanwhile'); continue }
      const first = picked.get(name)
      picked.set(name, { before: first ? first.before : target.value, after: [value] })
    }
  }
  const variables = [...picked].map(([name, v]) => ({ name, ...v })).filter((v) => v.before.join('\n') !== v.after.join('\n'))
  const added = filters.filter((f) => !screen.filters.some((s) => sameFilter(s, f)))
  const removed = screen.filters.filter((s) => !filters.some((f) => sameFilter(s, f)))
  for (const f of added) changes.push({ kind: 'filter', key: f.key, operator: String(f.operator), value: f.value })
  for (const v of variables) changes.push({ kind: 'variable', ...v })
  return { filters, variables, changes, added, removed, refused }
}

/** What the AI changed and has not been undone: the filters it turned on, the ones it took out, and each variable with its value before the first press and the value it set. */
export interface AiRecord {
  added: AdhocFilter[]
  removed: AdhocFilter[]
  variables: { name: string; before: string[]; after: string[] }[]
}

export const NO_RECORD: AiRecord = { added: [], removed: [], variables: [] }

/** The record of an earlier press and a later one in one: a variable keeps its first "before" and takes the later "after". */
export function mergeRecord(prior: AiRecord, r: Pick<ViewApplied, 'added' | 'removed' | 'variables'>): AiRecord {
  // a filter of an earlier press that this press took out was the AI's own: it is in neither list any more, so an undo does not bring it back
  const own = r.removed.filter((f) => prior.added.some((x) => sameFilter(x, f)))
  const added = [...prior.added.filter((f) => !own.some((x) => sameFilter(x, f))), ...r.added.filter((f) => !prior.added.some((x) => sameFilter(x, f)))]
  const removed = [...prior.removed, ...r.removed.filter((f) => !own.some((x) => sameFilter(x, f)))].filter((f, i, all) => all.findIndex((x) => sameFilter(x, f)) === i && !added.some((x) => sameFilter(x, f)))
  const variables = [...prior.variables]
  for (const v of r.variables) {
    const at = variables.findIndex((p) => p.name === v.name)
    if (at >= 0) variables[at] = { name: v.name, before: variables[at].before, after: v.after }
    else variables.push(v)
  }
  return { added, removed, variables }
}

const same = (a: string[], b: string[]) => a.join('\n') === b.join('\n')

/** The record kept to what is still as the AI left it (the editor's `stillAI`): a filter still in effect, a variable still at the value the AI set. What the person changed since is the person's. */
export function stillAI(rec: AiRecord, screen: ViewScreen): AiRecord {
  return {
    added: rec.added.filter((f) => screen.filters.some((s) => sameFilter(s, f))),
    removed: rec.removed.filter((f) => !screen.filters.some((s) => sameFilter(s, f))),
    variables: rec.variables.filter((v) => { const t = screen.targets.find((x) => x.name === v.name); return !!t && same(t.value, v.after) }),
  }
}

/** The changes to list, in words, of what is still the AI's. */
export function changesOf(rec: AiRecord): ViewChange[] {
  return [
    ...rec.added.map((f): ViewChange => ({ kind: 'filter', key: f.key, operator: String(f.operator), value: f.value })),
    ...rec.variables.map((v): ViewChange => ({ kind: 'variable', ...v })),
  ]
}

/** What one undo writes: only the entries still as the AI left them go back, and `kept` counts those the person changed since (left as they are). `write` is null when there is nothing to put back. */
export function undoOf(rec: AiRecord, screen: ViewScreen): { write: ViewWrite | null; kept: number } {
  const live = stillAI(rec, screen)
  const kept = (rec.added.length - live.added.length) + (rec.variables.length - live.variables.length)
  let filters: AdhocFilter[] | undefined
  if (live.added.length > 0) {
    // the filters the AI turned on come off; one it took out (the opposite of a filter it turned on, which is still there) comes back
    // through setFilter, so the limits hold, unless the person has put it in themselves
    let next = screen.filters.filter((s) => !live.added.some((f) => sameFilter(f, s)))
    for (const f of live.removed) {
      if (!live.added.some((a) => a.key === f.key && a.value === f.value && a.operator !== f.operator) || next.some((s) => sameFilter(s, f))) continue
      next = setFilter(next, f, true, screen.base) ?? next
    }
    if (!same(next.map(formatUrlFilter), screen.filters.map(formatUrlFilter))) filters = next
  }
  const variables = Object.fromEntries(live.variables.map((v) => [v.name, v.before]))
  const write: ViewWrite = { ...(filters ? { filters } : {}), ...(live.variables.length > 0 ? { variables } : {}) }
  return { write: filters || live.variables.length > 0 ? write : null, kept }
}

/** The request body of a press: names and the choices the bar lists, never a value read from a store. The cluster is the header's. */
export function viewBody(i: { text: string; screen: ViewScreen; dashboardId: string; time: { from: string; to: string }; lang: string }) {
  const variables = i.screen.targets.slice(0, MAX_VIEW_VARIABLES).map((t) => ({
    name: t.name.slice(0, 200), label: t.label.slice(0, 200),
    options: t.options.filter((o) => o.length <= ADHOC_VALUE_MAX).slice(0, MAX_VIEW_OPTIONS),
    value: t.value.filter((o) => o.length <= ADHOC_VALUE_MAX).slice(0, MAX_VIEW_OPTIONS),
  }))
  // the server refuses a request past 64 KiB whole: the choices are cut from the end of the longest list until the request fits, and
  // then the picked values likewise. The size is counted once and taken down by what each cut removes, so the cutting is linear.
  const sizeOf = (s: string) => JSON.stringify(s).length + 1
  let total = variables.reduce((n, v) => n + JSON.stringify({ ...v, options: [], value: [] }).length + 1 + v.options.reduce((m, o) => m + sizeOf(o), 0) + v.value.reduce((m, o) => m + sizeOf(o), 0), 0)
  for (const key of ['options', 'value'] as const) {
    while (total > VIEW_BUDGET) {
      const longest = variables.reduce((a, b) => (b[key].length > a[key].length ? b : a), variables[0])
      if (!longest || longest[key].length === 0) break
      total -= sizeOf(longest[key].pop() ?? '')
    }
  }
  return {
    task: 'adjust_view' as const,
    text: i.text.slice(0, 1000),
    actions: [...VIEW_ACTIONS],
    view: {
      variables,
      // the filters in effect as the floating chat is told them: a label and an operator, never a value
      filters: i.screen.filters.slice(0, 16).map((f) => ({ key: f.key.slice(0, 128), operator: String(f.operator).slice(0, 2) })),
    },
    time: i.time,
    answers: {},
    dashboard_id: i.dashboardId,
    tries: 0,
    lang: i.lang,
  }
}
