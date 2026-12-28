import { filterState, sameFilter, type AdhocFilter } from '../adhoc'
import type { Variable } from '../model'
import { savedCurrent, type ResolvedVariable } from '../variableState'
import { ALL } from '../variables'

// What a value's menu offers to do with the dashboard's filters and variables, worked out from a row's labels alone.
// Nothing here reads anything: the entries are made from what the row already holds, and each one only calls the
// function it was given when it is chosen.

/** What the view gives a panel to turn a filter on or off: the filters in effect, and the one function that changes them. */
export interface RowFilterEnv {
  current: AdhocFilter[]
  // the dashboard's own base filters among them (they cannot be turned off)
  base?: AdhocFilter[]
  change: (filter: AdhocFilter, on: boolean) => void
}

/** A choice variable a label can set: the label it is about, its value now, the values it can take and the value Unset goes back to. */
export interface VariableTarget {
  name: string
  label: string
  value: string[]
  options: string[]
  fallback: string[]
  // several values may be picked
  multi?: boolean
  // the list holds only a part of the choices, or could not be read
  cut?: boolean
  unread?: boolean
}

/** One filter of a menu: `label = value` or `label != value`, pressed while it is in effect, with why it cannot be turned on. */
export interface FilterEntry {
  key: string
  value: string
  operator: '=' | '!='
  pressed: boolean
  why?: string
  run: () => void
}

/** One variable entry of a menu: set the variable to the value, or (when it is that value) put it back. */
export interface VariableEntry {
  variable: string
  value: string
  unset: boolean
  run: () => void
}

/** The panel kinds whose value menu offers filters and variables: the cross-filter kinds, with the pie chart, the heatmap's one-series cell and the histogram bar of one series (the stat tile, gauge and bar gauge keep their one-click open). */
export const FILTER_KINDS: readonly string[] = ['timeseries', 'table', 'barchart', 'state-timeline', 'status-history', 'piechart', 'heatmap', 'histogram']

/** The value-menu kinds that offer no filter, each with why: a new kind in VALUE_KINDS has to be put in this list or in FILTER_KINDS (a test holds it). */
export const NO_FILTER_KINDS: Readonly<Record<string, string>> = {
  stat: 'a tile with one link opens it at a click, so it keeps no menu of its own',
  gauge: 'a gauge with one link opens it at a click',
  bargauge: 'a row with one link opens it at a click',
  trend: 'not in the cross-filter kinds of the reference products',
  xychart: 'not in the cross-filter kinds of the reference products',
  candlestick: 'not in the cross-filter kinds of the reference products',
  geomap: 'not in the cross-filter kinds of the reference products',
  canvas: 'not in the cross-filter kinds of the reference products',
  nodeGraph: 'a box is a workload of the call graph, not a series with labels to filter by',
}

/** The labels a filter may be made from: not the ones that start with two underscores, none empty. */
export const filterLabelsOf = (labels: Record<string, string> | undefined): string[] => Object.keys(labels ?? {}).filter((k) => !k.startsWith('__') && (labels?.[k] ?? '') !== '').sort()

/** A filter and an exclusion for each label of a row, each label by itself. */
export function filterEntriesOf(labels: Record<string, string> | undefined, env: RowFilterEnv): FilterEntry[] {
  return filterLabelsOf(labels).flatMap((key) => (['=', '!='] as const).map((operator) => {
    const filter: AdhocFilter = { key, operator, value: labels?.[key] ?? '' }
    // a base filter of the dashboard stands: it shows as on and cannot be taken off
    if (env.base?.some((b) => sameFilter(b, filter))) return { key, value: filter.value, operator, pressed: true, why: 'base', run: () => {} }
    const state = filterState(env.current, filter, env.base ?? [])
    // the opposite of a base filter is refused the same way: shown, with the reason, and nothing happens when chosen
    if (state.why === 'base') return { key, value: filter.value, operator, pressed: false, why: 'base', run: () => {} }
    return { key, value: filter.value, operator, pressed: state.on, ...(state.why ? { why: state.why } : {}), run: () => env.change(filter, !state.on) }
  }))
}

/** The variables a dashboard's labels can pick: a query variable made of `label_values(…, k)` is about k, any other choice variable about its own name. */
export function variableTargetsOf(defs: Variable[], resolved: ResolvedVariable[]): VariableTarget[] {
  return resolved.flatMap((r) => {
    // a hidden variable has no place on the bar to put it back from
    if ((r.kind !== 'query' && r.kind !== 'custom') || r.hide === 2) return []
    const def = defs.find((d) => d.name === r.name)
    const options = r.options.map((o) => o.value).filter((v) => v !== ALL)
    const own = def?.query?.fn === 'label_values' && def.query.label ? def.query.label : r.name
    const first = r.options.find((o) => o.value !== ALL)?.value
    const fallback = savedCurrent(def?.current)?.value ?? (r.includeAll ? [ALL] : first !== undefined ? [first] : [])
    return [{ name: r.name, label: own, value: r.value, options, fallback, ...(r.multi ? { multi: true } : {}), ...(r.truncated || r.partial?.length ? { cut: true } : {}), ...(r.error ? { unread: true } : {}) }]
  })
}

/** Set or Unset for each variable a label of the row is about: Set when the value is one of its choices and is not the only one picked, Unset (back to the saved value) when it is. */
export function variableEntriesOf(labels: Record<string, string> | undefined, targets: VariableTarget[], choose: (name: string, values: string[]) => void): VariableEntry[] {
  return targets.flatMap((t): VariableEntry[] => {
    const value = labels?.[t.label]
    if (value === undefined || value === '') return []
    const only = t.value.length === 1 && t.value[0] === value
    if (only) return t.fallback.length === 1 && t.fallback[0] === value ? [] : [{ variable: t.name, value, unset: true, run: () => choose(t.name, t.fallback) }]
    return t.options.includes(value) ? [{ variable: t.name, value, unset: false, run: () => choose(t.name, [value]) }] : []
  })
}
