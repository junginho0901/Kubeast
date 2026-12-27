// The AI help on the dashboard's view, the screen's side of "add a filter", "take a filter off" and "pick a variable" (S3 3-2,
// 12-09 7-8): the actions this screen registers for the task `adjust_view`, the check each passes again here (the server checked it
// too), and the request a press sends. Pure: the hook (useViewActions) and the bar (ViewActionsBar) draw it.
//
// The actions go through the same functions a click on a value's menu does (adhoc.ts setFilter, the page's chooseVariable),
// at once and without a card: they change the address of this view only, which saves nothing. One undo puts the whole
// batch back. A value is taken from the choices of the variables on the bar and from nowhere else.

import { ADHOC_MAX, ADHOC_VALUE_MAX, formatUrlFilter, isMulti, sameFilter, setFilter, valuesOf, type AdhocFilter } from '../adhoc'
import type { VariableTarget } from '../panels/valueFilters'
import { PLACEHOLDER, VIEW_ACTIONS, type ScreenAction } from './assist'
import { factsOf, type ClusterName, type FactList } from './facts'
import { listsWith, type Looked } from './lookFor'
import type { ViewWrite } from './viewParams'

// The most choices of one variable, and variables, a press tells the server (its own limits)
export const MAX_VIEW_OPTIONS = 200
export const MAX_VIEW_VARIABLES = 20
// the characters of the variables a press may send: the server's whole request is 64 KiB, and the words, labels and filters need room
export const VIEW_BUDGET = 48_000
// the most filters a press numbers for the server (its own limit)
export const MAX_VIEW_FILTERS = 16
// beside the registered actions, which the server's list of the editor and the view is held equal to: a newer one a server drops when it does not know it
const REMOVE_FILTER = 'remove_filter'

/** What the view lets the AI change: the filters in effect (the viewer's own, or the ad hoc variable's given ones), the base filters it cannot take off, and the choice variables. */
export interface ViewScreen {
  filters: AdhocFilter[]
  base: AdhocFilter[]
  targets: VariableTarget[]
}

/** One change, in words: a filter turned on, or a variable's value before and after. */
export type ViewChange =
  | { kind: 'filter'; key: string; operator: string; value: string }
  | { kind: 'unfilter'; key: string; operator: string; value: string }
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
const OPPOSITE: Record<string, string> = { '=': '!=', '!=': '=', '=|': '!=|', '!=|': '=|' }
const opposes = (a: AdhocFilter, b: AdhocFilter) => a.key === b.key && a.value === b.value && a.operator === OPPOSITE[b.operator]
const has = (list: AdhocFilter[], f: AdhocFilter) => list.some((x) => sameFilter(x, f))

/** The filters as a press numbers them (from 1): the ones that can be taken off first, so they are always among them, then the dashboard's base ones. */
export function numberedFilters(screen: Pick<ViewScreen, 'filters' | 'base'>): { filter: AdhocFilter; fixed: boolean }[] {
  return [...screen.filters.map((filter) => ({ filter, fixed: false })), ...screen.base.map((filter) => ({ filter, fixed: true }))].slice(0, MAX_VIEW_FILTERS)
}

/** The actions of an answer applied to the view's state, in order; each is checked again, and one that fails leaves the state as it was.
 *  `skip`: variables the person changed while the answer was awaited, which no action overwrites. `asked`: the screen as the
 *  press sent it, whose filters the numbers of `remove_filter` are of and whose filters the person has since changed.
 *  `moves`: the variables a change of one moves (movedBy): one of those is not set by the same answer, as its value is read again. */
export function applyViewActions(screen: ViewScreen, actions: ScreenAction[], opts: { skip?: ReadonlySet<string>; asked?: ViewScreen; moves?: (name: string) => string[] } = {}): ViewApplied {
  const asked = opts.asked ?? screen
  const numbered = numberedFilters(asked)
  let filters = screen.filters
  const picked = new Map<string, { before: string[]; after: string[] }>()
  const changes: ViewChange[] = []
  const refused: ViewApplied['refused'] = []
  for (const action of actions) {
    const a = action.args
    const refuse = (reason: string) => refused.push({ id: action.id, reason })
    const id: string = action.id
    if (!VIEW_ACTIONS.includes(action.id) && id !== REMOVE_FILTER) { refuse('not_registered'); continue }
    if ('cluster' in a || 'cluster_id' in a) { refuse('names_a_cluster'); continue }
    if (JSON.stringify(a).match(PLACEHOLDER)) { refuse('holds_a_placeholder'); continue }
    if (id === REMOVE_FILTER) {
      const one = typeof a.n === 'number' ? numbered[a.n - 1] : undefined
      if (!one) { refuse('unknown_filter'); continue }
      if (one.fixed || has(screen.base, one.filter)) { refuse('fixed_filter'); continue }
      // taken off or changed by the person while the answer was awaited
      if (!has(screen.filters, one.filter)) { refuse('edited_meanwhile'); continue }
      filters = setFilter(filters, one.filter, false, screen.base) ?? filters
    } else if (action.id === 'add_filter') {
      const { key, op, value } = a
      if (typeof key !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) || key.startsWith('__') || (op !== '=' && op !== '!=') || typeof value !== 'string' || value === '' || value.length > ADHOC_VALUE_MAX) { refuse('bad_args'); continue }
      if (!inList(labelChoices(screen.targets, key), value)) { refuse('value_not_listed'); continue }
      const f: AdhocFilter = { key, operator: op, value }
      // the person's own change since the press stands: a filter they put on against this one, or took off
      if (screen.filters.some((s) => opposes(s, f) && !has(asked.filters, s)) || (has(asked.filters, f) && !has(screen.filters, f))) { refuse('edited_meanwhile'); continue }
      const next = setFilter(filters, f, true, screen.base)
      if (!next) { refuse('filter_refused'); continue }
      filters = next
    } else {
      const { name, value } = a
      const reset = a.reset === true && a.values === undefined && value === undefined
      const several: unknown[] = Array.isArray(a.values) ? [...new Set(a.values)] : [value]
      if (typeof name !== 'string' || (!reset && (several.length === 0 || !several.every((v): v is string => typeof v === 'string' && v !== '' && v.length <= ADHOC_VALUE_MAX)))) { refuse('bad_args'); continue }
      const target = screen.targets.find((t) => t.name === name)
      if (!target) { refuse('unknown_variable'); continue }
      if (!reset && !several.every((v) => target.options.includes(v as string))) { refuse('value_not_listed'); continue }
      if (!reset && several.length > 1 && !target.multi) { refuse('not_multi'); continue }
      if (reset && target.fallback.length === 0) { refuse('bad_args'); continue }
      if (opts.skip?.has(name)) { refuse('edited_meanwhile'); continue }
      const first = picked.get(name)
      picked.set(name, { before: first ? first.before : target.value, after: reset ? target.fallback : (several as string[]) })
    }
  }
  const set = [...picked].map(([name, v]) => ({ name, ...v })).filter((v) => !same(v.before, v.after))
  const moved = new Set(set.flatMap((v) => opts.moves?.(v.name) ?? []))
  for (const v of set) if (moved.has(v.name)) refused.push({ id: 'set_variable', reason: 'moved_by_parent' })
  const variables = set.filter((v) => !moved.has(v.name))
  const added = filters.filter((f) => !screen.filters.some((s) => sameFilter(s, f)))
  const removed = screen.filters.filter((s) => !filters.some((f) => sameFilter(s, f)))
  for (const f of added) changes.push({ kind: 'filter', key: f.key, operator: String(f.operator), value: f.value })
  // one an added filter replaced is told by that one
  for (const f of removed) if (!added.some((x) => opposes(x, f))) changes.push(unfiltered(f))
  for (const v of variables) changes.push({ kind: 'variable', ...v })
  return { filters, variables, changes, added, removed, refused }
}

const unfiltered = (f: AdhocFilter): ViewChange => ({ kind: 'unfilter', key: f.key, operator: String(f.operator), value: isMulti(f.operator) ? valuesOf(f).join(', ') : f.value })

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
  const own = r.removed.filter((f) => has(prior.added, f))
  // and one an earlier press took off that this press put back is as it was before the AI
  const back = r.added.filter((f) => has(prior.removed, f))
  const added = [...prior.added.filter((f) => !has(own, f)), ...r.added.filter((f) => !has(prior.added, f) && !has(back, f))]
  const removed = [...prior.removed.filter((f) => !has(back, f)), ...r.removed.filter((f) => !has(own, f))].filter((f, i, all) => all.findIndex((x) => sameFilter(x, f)) === i && !has(added, f))
  const variables = [...prior.variables]
  for (const v of r.variables) {
    const at = variables.findIndex((p) => p.name === v.name)
    if (at >= 0) variables[at] = { name: v.name, before: variables[at].before, after: v.after }
    else variables.push(v)
  }
  // one set back to what it was before the AI is no change of the AI's
  return { added, removed, variables: variables.filter((v) => !same(v.before, v.after)) }
}

const same = (a: string[], b: string[]) => a.join('\n') === b.join('\n')

/** The record kept to what is still as the AI left it (the editor's `stillAI`): a filter still in effect, a variable still at the value the AI set. What the person changed since is the person's. */
export function stillAI(rec: AiRecord, screen: ViewScreen): AiRecord {
  const added = rec.added.filter((f) => has(screen.filters, f))
  // one an added filter replaced comes back only while that one stands; one that was only taken off, while the person has not put its opposite on
  const stands = (f: AdhocFilter) => (rec.added.some((x) => opposes(x, f)) ? added.some((x) => opposes(x, f)) : !screen.filters.some((s) => opposes(s, f)))
  return {
    added,
    removed: rec.removed.filter((f) => !has(screen.filters, f) && stands(f)),
    variables: rec.variables.filter((v) => { const t = screen.targets.find((x) => x.name === v.name); return !!t && same(t.value, v.after) }),
  }
}

/** The changes to list, in words, of what is still the AI's. */
export function changesOf(rec: AiRecord): ViewChange[] {
  return [
    ...rec.added.map((f): ViewChange => ({ kind: 'filter', key: f.key, operator: String(f.operator), value: f.value })),
    ...rec.removed.filter((f) => !rec.added.some((x) => opposes(x, f))).map(unfiltered),
    ...rec.variables.map((v): ViewChange => ({ kind: 'variable', ...v })),
  ]
}

/** What one undo writes: only the entries still as the AI left them go back, `kept` counts those the person changed since (left as
 *  they are) and `full` the filters there was no room to put back. `write` is null when there is nothing to put back. */
export function undoOf(rec: AiRecord, screen: ViewScreen): { write: ViewWrite | null; kept: number; full?: number } {
  let full = 0
  const live = stillAI(rec, screen)
  const pure = (of: AiRecord) => of.removed.filter((f) => !rec.added.some((x) => opposes(x, f))).length
  let kept = (rec.added.length - live.added.length) + (pure(rec) - pure(live)) + (rec.variables.length - live.variables.length)
  let filters: AdhocFilter[] | undefined
  if (live.added.length > 0 || live.removed.length > 0) {
    // the filters the AI turned on come off and the ones it took out come back, through setFilter so the limits hold
    let next = screen.filters.filter((s) => !has(live.added, s))
    for (const f of live.removed) {
      if (has(next, f)) continue
      const put = setFilter(next, f, true, screen.base)
      if (put) next = put
      else if (next.length >= ADHOC_MAX) full++
      else kept++
    }
    if (!same(next.map(formatUrlFilter), screen.filters.map(formatUrlFilter))) filters = next
  }
  const variables = Object.fromEntries(live.variables.map((v) => [v.name, v.before]))
  const write: ViewWrite = { ...(filters ? { filters } : {}), ...(live.variables.length > 0 ? { variables } : {}) }
  return { write: filters || live.variables.length > 0 ? write : null, kept, ...(full > 0 ? { full } : {}) }
}

// the choices the person's words hold come first, then the ones that hold a word of theirs, so a cut list keeps them
function namedFirst(options: string[], words: string): string[] {
  const parts = words.split(/[^\p{L}\p{N}_.-]+/u).filter((w) => w.length >= 3)
  const rank = (o: string) => {
    const low = o.toLowerCase()
    return o.length > 1 && words.includes(low) ? 0 : parts.some((w) => low.includes(w)) ? 1 : 2
  }
  const ranked = options.map((o) => ({ o, r: rank(o) }))
  return [0, 1, 2].flatMap((r) => ranked.filter((x) => x.r === r).map((x) => x.o))
}

// the names a look in the store gave for a variable's list
const foundFor = (looked: Looked | undefined, name: string): string[] => (looked?.found ?? []).filter((f) => f.list === `variable:${name}`).flatMap((f) => f.names)

/** The screen with the names a look gave among their variables' choices: what an answer to that request may pick. */
export function screenWith(screen: ViewScreen, looked: Looked | undefined): ViewScreen {
  if (!looked) return screen
  return { ...screen, targets: screen.targets.map((t) => ({ ...t, options: [...new Set([...t.options, ...foundFor(looked, t.name)])] })) }
}

/** The request body of a press: names, the choices the bar lists and what the screen knows (`facts`), never a value read from a store. The cluster is the header's. */
export function viewBody(i: { text: string; screen: ViewScreen; dashboardId: string; time: { from: string; to: string }; lang: string; timeZone?: string; cluster?: string; clusters?: readonly ClusterName[]; looked?: Looked }) {
  const words = i.text.toLowerCase()
  const targets = i.screen.targets.slice(0, MAX_VIEW_VARIABLES)
  const variables = targets.map((t) => ({
    name: t.name.slice(0, 200), label: t.label.slice(0, 200),
    options: [...new Set([...foundFor(i.looked, t.name), ...namedFirst(t.options, words)])].filter((o) => o.length <= ADHOC_VALUE_MAX).slice(0, MAX_VIEW_OPTIONS),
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
  // a filter's value goes only when it is one of the choices sent; a filter of several values goes by its label and operator
  const filters = numberedFilters(i.screen).map(({ filter, fixed }) => ({
    key: filter.key, op: String(filter.operator), value: isMulti(filter.operator) ? '' : filter.value, fixed,
    choices: variables.filter((v) => targets.find((t) => t.name === v.name)?.label === filter.key).flatMap((v) => v.options),
  }))
  const lists = targets.flatMap((t, at): FactList[] => {
    const cut = !!t.cut || variables[at].options.length < t.options.length
    return t.unread ? [{ of: `variable:${t.name}` as const, state: 'failed' as const }] : cut ? [{ of: `variable:${t.name}` as const, state: 'ok' as const, cut }] : []
  })
  return {
    task: 'adjust_view' as const,
    text: i.text.slice(0, 1000),
    actions: [...VIEW_ACTIONS, REMOVE_FILTER],
    facts: factsOf({
      timeZone: i.timeZone ?? '', text: i.text.slice(0, 1000), cluster: i.cluster, clusters: i.clusters, filters, lists: i.looked ? listsWith(lists, i.looked) : lists,
      variables: targets.map((t, at) => ({ name: variables[at].name, multi: !!t.multi })),
    }),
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
