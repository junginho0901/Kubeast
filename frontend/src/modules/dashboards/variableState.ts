// A dashboard's variables at their current values, worked out in their order (each may name the ones before it, as
// Grafana chains them): the options of each kind, the regex and sort of a query variable, the All option, and the
// value the address, the saved current or the first option gives. The kinds run are query, custom, interval and
// cluster, and textbox, constant, switch, groupby and adhoc (filters) written in.

import { filterText, formatUrlFilter, parseUrlFilters, savedFilters, type AdhocFilter } from './adhoc'
import { ALL, interpolate, interpolateLogQL, interpolateLogsQL, interpolatePromQL, unreadVariable, type QueryText, type Scope, type ScopeVariable } from './variables'
import { screenInterval, isScreenStep } from './interval'
import { formatDay, isDay, todayIn, validZone } from './dateVariable'
import type { Variable, VariableOption } from './model'
import { MAX_CLUSTERS_PER_PANEL, savedClusters } from './multiCluster'
// (not from panelState, which imports this file)
import { variableDependencies } from './edit/variableDependencies'
import { retryAfterMs } from '@/services/queryDefaults'

export interface VariableQueryRequest {
  fn: string
  // the query or selector, the variables before it written in
  expr: string
  label?: string
  store: string
  cluster: string
  // the store's name; unset or empty is the cluster's default store (part of every cache key)
  source?: string
  fromMs: number
  toMs: number
}

// The options a query variable's store gives for one request: texts, before the variable's regex and sort.
// (truncated: the store cut the list at its own limit, so options may be missing)
export type VariableFetcher = (req: VariableQueryRequest) => Promise<string[] | { values: string[]; truncated?: boolean }>

export interface ResolvedVariable {
  name: string
  label: string
  kind: string
  hide: number
  multi: boolean
  includeAll: boolean
  // the custom all value (Grafana allValue, often .*), written raw for All
  allValue?: string
  // the named metrics store the variable reads; unset is the cluster's default store
  source?: string
  options: VariableOption[]
  value: string[]
  text: string[]
  // the options could not be read: why (the value stays as saved)
  error?: string
  // the variable its query names that has no value (its options could not be read): this one was not asked, and the
  // screen words the reason (error holds that variable's name)
  unreadParent?: string
  // a query variable whose options the store cut (cutAt: the number of options All stands for, the static options included)
  dropped?: { from: 'address' | 'saved'; values: string[] }
  truncated?: boolean
  cutAt?: number
  // a label_values (or other) list asked of several clusters: those that did not answer, and why
  partial?: { cluster: string; error: string }[]
  // a cut label_values or metrics list can be searched in the store as the person types: what the search needs (the variable's selector with the variables before it written in, its regex and sort)
  search?: { fn: 'label_values' | 'metrics'; expr: string; label?: string; cluster: string; source?: string; regex?: string; sort: number; extras: QueryOptionExtras }
  // the library variable this one is, and one the viewer may not read or that is gone: nothing is asked for it
  library?: { name: string; uses: number }
  missing?: boolean
  // missing because its read failed
  unread?: boolean
  // a kind not run yet (switch, adhoc), kept at its saved value
  notRun?: boolean
  // an ad hoc variable's filters (base filters first)
  filters?: AdhocFilter[]
  // the same without the base filters: what the address holds and a write puts back (the base filters stand whatever is written)
  given?: AdhocFilter[]
  // a query variable whose query was not sent: the textbox named stands outside a quoted string of it and its value is
  // neither a number, a duration nor a name (the value stays as saved)
  refused?: string
  // a choice variable that takes a value the viewer types besides its options (ext.allowCustom)
  allowCustom?: boolean
  // the picker takes a typed value, though the variable is free text only while one is picked (allowCustomValue)
  typing?: boolean
  // values of the address a change above left behind that the list does not hold: the page takes them out of the address
  stale?: string[]
  // a choice variable that must keep a value: its picker does not close on none (ext.required)
  required?: boolean
  // a date variable's day, YYYY-MM-DD: what its picker holds (value is the day as the dashboard writes it)
  day?: string
}

export interface VariableContext {
  fromMs: number
  toMs: number
  // the clusters the person reaches, for a cluster variable
  clusters: { id: string; name: string }[]
  // the dashboard's scope cluster: a cluster id, or * for the one a cluster variable picks
  scopeCluster: string
  // the console's selected cluster: the default of a cluster variable on a * dashboard
  selectedCluster: string
  // the most clusters a panel is asked of (chart multicluster.maxClustersPerPanel); unset is MAX_CLUSTERS_PER_PANEL
  maxClusters?: number
  // values in the address (var-<name>), one per entry
  selections: Record<string, string[]>
  // the address's values as they were when a variable above them was changed (movedBy): gone from the list without a word
  left?: Record<string, string[]>
  builtIns?: Record<string, string>
  // the time today is read at (tests); the clock when absent
  nowMs?: number
}

/** The value Grafana saved as current: its value and text, each a string or a list. */
export function savedCurrent(current: unknown): { value: string[]; text: string[] } | null {
  if (!current || typeof current !== 'object') return null
  const c = current as { value?: unknown; text?: unknown }
  const list = (x: unknown): string[] => (Array.isArray(x) ? x.map(String) : x === undefined || x === null ? [] : [String(x)])
  const value = list(c.value)
  if (value.length === 0) return null
  const text = list(c.text)
  return { value, text: text.length === value.length ? text : value }
}

/** A variable's regex as Grafana reads it: /pattern/flags, or the bare pattern. */
export function variableRegex(regex: string | undefined): RegExp | null {
  const s = (regex ?? '').trim()
  if (!s) return null
  const m = /^\/(.*)\/([gimsuy]*)$/s.exec(s)
  try {
    return m ? new RegExp(m[1], m[2].replace('g', '')) : new RegExp(s)
  } catch {
    return null
  }
}

/** The style that, while a variable is pointed at, dims the panels outside its reach (opacity 0.3, no clicks) and outlines the ones inside; a name that is no panel key is left out. */
export function variableFocusCss(reach: string[]): string {
  const keys = reach.filter((k) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(k))
  const inside = keys.map((k) => `[data-focus-var] [data-panel="${k}"]`)
  return '[data-focus-var] [data-panel]{opacity:.3;pointer-events:none;transition:opacity .15s}'
    + (inside.length ? `${inside.join(',')}{opacity:1;pointer-events:auto;outline:2px solid var(--color-primary-400);outline-offset:-2px}` : '')
}

/** The options of a query variable from its store's texts: the regex keeps and cuts them (group 1, or groups text and value), then the sort. */
export function queryOptions(texts: string[], regex?: string, sort = 0, extras: QueryOptionExtras = {}): VariableOption[] {
  const re = variableRegex(regex)
  const onText = extras.regexApplyTo === 'text'
  const seen = new Set<string>()
  const out: VariableOption[] = []
  for (const raw of texts) {
    let text = raw
    let value = raw
    if (re) {
      const m = re.exec(raw)
      if (!m) continue
      if (m.groups && (m.groups.text !== undefined || m.groups.value !== undefined)) {
        value = m.groups.value ?? m.groups.text ?? raw
        text = m.groups.text ?? value
      } else if (m.length > 1 && m[1] !== undefined) {
        text = m[1]
        // applied to the text, the regex leaves the value as the store gave it
        value = onText ? raw : m[1]
      }
    }
    if (seen.has(value)) continue
    seen.add(value)
    out.push({ text, value })
  }
  const fixed = (extras.staticOptions ?? []).filter((o) => !seen.has(o.value))
  if (fixed.length === 0) return sortOptions(out, sort)
  if (extras.staticOptionsOrder === 'sorted') return sortOptions([...fixed, ...out], sort)
  const queried = sortOptions(out, sort)
  return extras.staticOptionsOrder === 'after' ? [...queried, ...fixed] : [...fixed, ...queried]
}

/** What a query variable's options take besides its query: Grafana's static options and where they go, and which of an option's text and value its regex reads. */
export interface QueryOptionExtras {
  staticOptions?: VariableOption[]
  staticOptionsOrder?: 'before' | 'after' | 'sorted'
  regexApplyTo?: 'value' | 'text'
}

/** The extras a variable carries in its ext, as an import keeps them (staticOptions, staticOptionsOrder, regexApplyTo). */
export function queryOptionExtras(ext: Record<string, unknown> | undefined): QueryOptionExtras {
  const out: QueryOptionExtras = {}
  if (Array.isArray(ext?.staticOptions)) {
    const seen = new Set<string>()
    out.staticOptions = []
    for (const o of ext.staticOptions as unknown[]) {
      if (!o || typeof o !== 'object') continue
      const { text, value } = o as { text?: unknown; value?: unknown }
      const v = value === undefined || value === null ? (text === undefined || text === null ? '' : String(text)) : String(value)
      if (v === '' || seen.has(v)) continue
      seen.add(v)
      out.staticOptions.push({ text: text === undefined || text === null ? v : String(text), value: v })
    }
  }
  if (ext?.staticOptionsOrder === 'before' || ext?.staticOptionsOrder === 'after' || ext?.staticOptionsOrder === 'sorted') out.staticOptionsOrder = ext.staticOptionsOrder
  if (ext?.regexApplyTo === 'value' || ext?.regexApplyTo === 'text') out.regexApplyTo = ext.regexApplyTo
  return out
}

const naturalCollator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

/** Grafana's variable sort: 0 none, 1/2 alphabetical, 3/4 numerical, 5/6 alphabetical without case, 7/8 natural (each ascending, then descending). */
export function sortOptions(options: VariableOption[], sort: number): VariableOption[] {
  if (!sort) return options
  const desc = sort % 2 === 0
  const byText = (a: VariableOption, b: VariableOption): number => {
    switch (sort) {
      case 1: case 2: return a.text < b.text ? -1 : a.text > b.text ? 1 : 0
      case 3: case 4: {
        const n = (s: string) => {
          const m = /-?\d+(\.\d+)?/.exec(s)
          return m ? parseFloat(m[0]) : -Infinity
        }
        return n(a.text) - n(b.text)
      }
      case 5: case 6: return a.text.toLowerCase() < b.text.toLowerCase() ? -1 : a.text.toLowerCase() > b.text.toLowerCase() ? 1 : 0
      default: return naturalCollator.compare(a.text, b.text)
    }
  }
  const sorted = [...options].sort(byText)
  return desc ? sorted.reverse() : sorted
}

/**
 * The variables whose list a change of `name` can move: those that read it, through any others, and, for a cluster
 * variable, every query variable. What the address still holds for them is left over from before the change.
 */
export function movedBy(variables: Variable[], name: string): string[] {
  const moved = new Set([name])
  const cluster = variables.some((v) => v.name === name && v.kind === 'cluster')
  const deps = variableDependencies(variables)
  for (let more = true; more;) {
    more = false
    for (const [i, d] of deps.entries()) {
      if (moved.has(d.name) || !(cluster && variables[i].kind === 'query' || d.reads.some((r) => moved.has(r)))) continue
      moved.add(d.name)
      more = true
    }
  }
  moved.delete(name)
  return [...moved]
}

/**
 * The variables that take typed values whose list moves when the console's selected cluster changes: query variables of a
 * `*` dashboard that no cluster variable holds to a cluster (none, or one with no value in the address and no saved
 * cluster that exists). What the address holds for them is then left over, as after a change of a variable above.
 */
export function movedByConsole(variables: Variable[], selections: Record<string, string[]>, clusters: readonly { id: string }[], scopeCluster: string): string[] {
  if (scopeCluster && scopeCluster !== '*') return []
  const held = variables.find((v) => v.kind === 'cluster')
  if (held && (selections[held.name]?.length || savedClusters(held).some((id) => clusters.some((c) => c.id === id)))) return []
  return variables.filter((v) => v.kind === 'query' && (v.ext as Record<string, unknown> | undefined)?.allowCustomValue === true).map((v) => v.name)
}

/** Takes out of the address the values a change above left behind (stale); the other values of those variables stay. */
export function dropStale(p: URLSearchParams, variables: readonly Pick<ResolvedVariable, 'name' | 'stale'>[]): void {
  for (const v of variables) {
    if (!v.stale) continue
    const kept = p.getAll(`var-${v.name}`).filter((x) => !v.stale!.includes(x))
    p.delete(`var-${v.name}`)
    for (const x of kept) p.append(`var-${v.name}`, x)
  }
}

/** The value of a variable: the address's when its options hold it, else the saved one when they do, else the first option. */
export function pickValue(options: VariableOption[], multi: boolean, includeAll: boolean, selection: string[] | undefined, saved: { value: string[]; text: string[] } | null, allowCustom = false, typed = false): { value: string[]; text: string[] } {
  // a variable that allows the viewer's own values keeps a value the options do not list (All stays an option's)
  const known = (v: string, own = allowCustom) => v === ALL ? includeAll : own && v !== '' || options.some((o) => o.value === v)
  const textOf = (v: string) => (v === ALL ? 'All' : options.find((o) => o.value === v)?.text ?? v)
  const take = (values: string[], own = allowCustom) => {
    const kept = values.filter((v) => known(v, own))
    const chosen = kept.includes(ALL) ? [ALL] : multi ? kept : kept.slice(0, 1)
    return chosen.length > 0 ? { value: chosen, text: chosen.map(textOf) } : null
  }
  // with neither, the first option that is not All, as scenes picks it (All is no option there)
  const first = options.find((o) => o.value !== ALL)
  const fallback = first ? { value: [first.value], text: [first.text] } : includeAll ? { value: [ALL], text: ['All'] } : { value: [], text: [] }
  // typed: the address's values are the viewer's own and are kept, the saved one is not (Grafana's allowCustomValue)
  return take(selection ?? [], allowCustom || typed) ?? take(saved?.value ?? []) ?? fallback
}

const INTERVAL_AUTO = /^\$__auto_interval_\w+$|^auto$/

// no answer, or a gateway's word for none; a refusal, a limit and a full server answered
function unanswered(error: unknown): boolean {
  const status = (error as { response?: { status?: number } } | null | undefined)?.response?.status
  return status === undefined || status === 502 || status === 504 || (status === 503 && retryAfterMs(error) === null)
}

/**
 * Every variable at its value, in order. fetch answers a query variable's options; a failure keeps that variable at
 * its saved value and goes on, so one store that does not answer does not stop the dashboard.
 */
export async function resolveVariables(variables: Variable[], ctx: VariableContext, fetch: VariableFetcher): Promise<ResolvedVariable[]> {
  const out: ResolvedVariable[] = []
  // of several clusters, one that did not answer is not asked again by the later variables: its timeout is waited out once
  const silent = new Map<string, unknown>()
  for (const v of variables) {
    const scope: Scope = { variables: toScope(out, true), fromMs: ctx.fromMs, toMs: ctx.toMs, interval: '', intervalMs: 0, builtIns: ctx.builtIns }
    const base: ResolvedVariable = {
      name: v.name, label: v.label || v.name, kind: v.kind, hide: v.hide ?? 0, multi: !!v.multi, includeAll: !!v.includeAll,
      allValue: v.allValue || undefined, options: [], value: [], text: [], ...(v.source ? { source: v.source } : {}),
      ...(v.libraryVariable && !v.libraryVariable.missing ? { library: { name: v.libraryVariable.name ?? v.name, uses: v.libraryVariable.uses ?? 0 } } : {}),
    }
    // a library variable that was not filled in has no definition, so its kind says nothing: it has no value, and the
    // error keeps a panel that names it from being asked with an empty one
    if (v.libraryVariable?.missing) {
      out.push({ ...base, error: 'the library variable cannot be read', missing: true, ...(v.libraryVariable.unread ? { unread: true } : {}) })
      continue
    }
    const saved = savedCurrent(v.current)
    const selection = ctx.selections[v.name]
    const ext = (v.ext ?? {}) as Record<string, unknown>
    const choiceKind = v.kind === 'query' || v.kind === 'custom'
    // values of the address the list does not hold, which another value stands in for: said, except where a change above left them
    const dropped = (options: VariableOption[], allowCustom = false): Pick<ResolvedVariable, 'dropped'> => {
      const values = (selection ?? []).filter((x) => x !== '' && !(x === ALL ? v.includeAll : allowCustom || options.some((o) => o.value === x)) && !ctx.left?.[v.name]?.includes(x))
      return values.length > 0 ? { dropped: { from: 'address', values } } : {}
    }
    const free = ext.allowCustom === true
    if (choiceKind && free) base.allowCustom = true
    // Grafana's allowCustomValue as an import keeps it (a v2 file writes it true unasked): the viewer may type a value,
    // and the variable is free text only while a value the list does not hold is picked, so the queries stay as they were
    const typed = choiceKind && ext.allowCustomValue === true
    if (typed) base.typing = true
    const ownValue = (picked: { value: string[] }, options: VariableOption[]) => (typed && picked.value.some((x) => x !== ALL && !options.some((o) => o.value === x)) ? { allowCustom: true } : {})
    if (choiceKind && ext.required === true) base.required = true
    // what a change above left in the address is not a value the viewer typed: where the list does not hold it, it goes
    const staleOf = (options: VariableOption[]) => (typed ? (selection ?? []).filter((x) => x !== '' && x !== ALL && !options.some((o) => o.value === x) && !!ctx.left?.[v.name]?.includes(x)) : [])
    switch (v.kind) {
      case 'textbox':
      case 'constant': {
        const given = v.kind === 'textbox' ? selection?.[0] : undefined
        const value = given ?? (typeof ext.query === 'string' ? ext.query : saved?.value[0] ?? '')
        out.push({ ...base, multi: false, includeAll: false, hide: v.kind === 'constant' ? 2 : base.hide, value: [value], text: [value] })
        continue
      }
      case 'date': {
        const zone = typeof ext.timezone === 'string' ? ext.timezone : ''
        const fmt = typeof ext.format === 'string' ? ext.format : ''
        const savedDay = typeof (saved?.value[0]) === 'string' ? saved!.value[0] : ''
        const zoneKnown = validZone(zone)
        // a day or zone that is no day or zone is said, not read as today or the browser's without a word
        const asked = selection?.[0]
        const wrong = !zoneKnown ? `time zone ${zone}` : asked && !isDay(asked) ? `day ${asked}` : savedDay && !isDay(savedDay) ? `day ${savedDay}` : undefined
        const day = [asked, savedDay].find((d): d is string => !!d && isDay(d)) ?? todayIn(zoneKnown ? zone : '', ctx.nowMs ?? Date.now())
        const written = formatDay(day, fmt, zoneKnown ? zone : '')
        out.push({ ...base, multi: false, includeAll: false, value: [written], text: [written], day, ...(wrong ? { error: wrong } : {}) })
        continue
      }
      case 'cluster': {
        const scoped = ctx.scopeCluster && ctx.scopeCluster !== '*'
        const clusters = scoped ? ctx.clusters.filter((c) => c.id === ctx.scopeCluster) : ctx.clusters
        const options = (scoped && clusters.length === 0 ? [{ id: ctx.scopeCluster, name: ctx.scopeCluster }] : clusters).map((c) => ({ text: c.name, value: c.id }))
        const multi = !scoped && !!v.multi
        // several values open on the saved default's clusters that exist, else on the one selected (never the first)
        const saved = multi ? options.filter((o) => savedClusters(v).includes(o.value)) : []
        const fallback = saved.length > 0 ? saved : options.filter((o) => o.value === ctx.selectedCluster)
        const picked = pickValue(options, multi, false, selection, fallback.length > 0 ? { value: fallback.map((o) => o.value), text: fallback.map((o) => o.text) } : null)
        // the saved default's clusters that are gone change what a sum over several is of
        const gone = multi && !selection ? savedClusters(v).filter((id) => !options.some((o) => o.value === id)) : []
        // with no cluster listed there is nothing the panels are of to name
        out.push({ ...base, multi, includeAll: false, options, ...picked, ...(gone.length > 0 && picked.value.length > 0 ? { dropped: { from: 'saved' as const, values: gone } } : dropped(options)) })
        continue
      }
      case 'custom':
      case 'interval': {
        let options = [...(v.options ?? [])].filter((o, i, all) => all.findIndex((x) => x.value === o.value) === i)
        if (v.kind === 'interval' && ext.auto === true && !options.some((o) => o.value === 'auto')) options = [{ text: 'auto', value: 'auto' }, ...options]
        const withAll = v.includeAll ? [{ text: 'All', value: ALL }, ...options] : options
        const stale = v.kind === 'custom' && !free ? staleOf(withAll) : []
        const picked = pickValue(withAll, !!v.multi, !!v.includeAll, stale.length > 0 ? selection?.filter((x) => !stale.includes(x)) : selection, saved, v.kind === 'custom' && free, v.kind === 'custom' && typed)
        if (v.kind === 'interval' && picked.value.length === 1 && INTERVAL_AUTO.test(picked.value[0])) {
          const steps = typeof ext.auto_count === 'number' ? ext.auto_count : 30
          const min = typeof ext.auto_min === 'string' ? ext.auto_min : '10s'
          let auto = '1m'
          // the minimum where it is an interval
          let floor = min
          try {
            auto = screenInterval(ctx.toMs - ctx.fromMs, steps, min).interval
          } catch { floor = '' /* a min that is no interval keeps 1m */ }
          // nothing is said of a step auto can give: a link carries the step auto was at its own range (${__all_variables}).
          // A value no range makes auto give was written by hand, and is said.
          const odd = (dropped(withAll).dropped?.values ?? []).filter((x) => !INTERVAL_AUTO.test(x) && !isScreenStep(x, floor))
          out.push({ ...base, options: withAll, value: [auto], text: ['auto'], ...(odd.length > 0 ? { dropped: { from: 'address' as const, values: odd } } : {}) })
          continue
        }
        out.push({ ...base, options: withAll, ...picked, ...ownValue(picked, withAll), ...dropped(withAll, base.allowCustom || (v.kind === 'custom' && typed)), ...(stale.length > 0 ? { stale } : {}) })
        continue
      }
      case 'query': {
        const q = v.query ?? { fn: 'raw' }
        // options that cannot be read keep what the address chose, held as free text (as a typed value, escaped where it is
        // written); with nothing chosen there, the saved value
        const unreadOptions = () => {
          const asked = (selection ?? []).filter((x) => x !== '' && (x !== ALL || (!!v.includeAll && !!v.allValue)))
          const kept = asked.length === 0
            ? saved ?? { value: [], text: [] }
            : { value: asked.includes(ALL) ? [ALL] : v.multi ? asked : asked.slice(0, 1), text: [] as string[] }
          if (asked.length > 0) kept.text = kept.value.map((x) => (x === ALL ? 'All' : x))
          return { ...kept, options: kept.value.map((value, i) => ({ value, text: kept.text[i] ?? value })), ...(asked.length > 0 ? { allowCustom: true } : {}) }
        }
        // as a panel's query is written: a textbox before it stays in its string, and one outside every string that is
        // neither a number, a duration nor a name sends no query (the chosen or saved value stays). $__range is the range read.
        const rangeS = Math.max(1, Math.round((ctx.toMs - ctx.fromMs) / 1000))
        const ranged = { ...scope, builtIns: { ...scope.builtIns, __range: `${rangeS}s`, __range_s: String(rangeS), __range_ms: String(ctx.toMs - ctx.fromMs) } }
        const written: QueryText = v.store === 'prometheus' || !v.store ? interpolatePromQL(q.expr ?? '', ranged)
          : v.store === 'loki' ? interpolateLogQL(q.expr ?? '', ranged)
            : v.store === 'victorialogs' ? interpolateLogsQL(q.expr ?? '', ranged) : interpolate(q.expr ?? '', ranged, false)
        if (written.refused !== undefined) {
          out.push({ ...base, ...unreadOptions(), refused: written.refused })
          continue
        }
        // a query that names a variable with no value (its options could not be read) is not sent: this one has none either
        const unread = unreadVariable(q.expr ?? '', scope)
        if (unread !== undefined) {
          out.push({ ...base, ...unreadOptions(), error: unread, unreadParent: unread })
          continue
        }
        const cluster = clusterOf(out, ctx)
        const ask = (of: string) => fetch({
          fn: q.fn, expr: written.text, label: q.label, store: v.store ?? 'prometheus', ...(v.source ? { source: v.source } : {}), cluster: of, fromMs: ctx.fromMs, toMs: ctx.toMs,
        })
        try {
          // over several clusters the options are their union; one that does not answer is said beside the variable
          const { ids } = clustersOf(out, ctx)
          let texts: string[]
          let cut: boolean
          let partial: { cluster: string; error: string }[] = []
          if (ids.length > 1) {
            const answers = await Promise.allSettled(ids.map((id) => (silent.has(id) ? Promise.reject(silent.get(id)) : ask(id))))
            const lost = answers.flatMap((a, i) => (a.status === 'rejected' && unanswered(a.reason) ? [{ id: ids[i], reason: a.reason }] : []))
            // every cluster failing alike says nothing about one of them (a query the store cannot run)
            if (lost.length < ids.length) for (const l of lost) silent.set(l.id, l.reason)
            const read = answers.flatMap((a) => (a.status === 'fulfilled' ? [a.value] : []))
            const failed = answers.flatMap((a, i) => (a.status === 'rejected' ? [{ cluster: ids[i], error: errorText(a.reason), reason: a.reason }] : []))
            if (read.length === 0) throw failed[0].reason
            texts = read.flatMap((r) => (Array.isArray(r) ? r : r.values))
            cut = read.some((r) => !Array.isArray(r) && r.truncated === true)
            partial = failed.map((f) => ({ cluster: f.cluster, error: f.error }))
          } else {
            const read = await ask(cluster)
            texts = Array.isArray(read) ? read : read.values
            cut = !Array.isArray(read) && read.truncated === true
          }
          const options = queryOptions(texts, v.regex, v.sort ?? 0, queryOptionExtras(v.ext))
          const withAll = v.includeAll ? [{ text: 'All', value: ALL }, ...options] : options
          const open = free || cut || partial.length > 0
          // a cut or partial list keeps the value, as before allowCustomValue was read
          const stale = open ? [] : staleOf(withAll)
          const picked = pickValue(withAll, !!v.multi, !!v.includeAll, stale.length > 0 ? selection?.filter((x) => !stale.includes(x)) : selection, saved, open, typed)
          out.push({ ...base, ...(stale.length > 0 ? { stale } : {}), options: withAll, ...picked, ...ownValue(picked, withAll), ...dropped(withAll, open || typed), ...(partial.length > 0 ? { partial } : {}), ...(cut ? { truncated: true, cutAt: options.length, allowCustom: true } : {}), ...(cut && ids.length < 2 && (q.fn === 'label_values' || q.fn === 'metrics') && (v.store ?? 'prometheus') === 'prometheus' ? { search: { fn: q.fn, expr: written.text, label: q.label, cluster, ...(v.source ? { source: v.source } : {}), regex: v.regex, sort: v.sort ?? 0, extras: queryOptionExtras(v.ext) } } : {}) })
        } catch (err) {
          out.push({ ...base, ...unreadOptions(), error: errorText(err) })
        }
        continue
      }
      case 'adhoc': {
        // the address's filters first, else the saved ones; base filters always stand
        const given = selection && selection.length > 0 ? parseUrlFilters(selection) : savedFilters(ext.filters)
        const filters = [...savedFilters(ext.baseFilters), ...given]
        out.push({ ...base, multi: false, includeAll: false, hide: base.hide, filters, given, value: filters.map(formatUrlFilter), text: filters.map((f) => filterText(f)) })
        continue
      }
      case 'groupby': {
        // the label names a person picks; written into a query as a comma list, each one a plain label name
        const names = (selection ?? saved?.value ?? []).filter((n) => /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(n))
        const options = (v.options ?? []).map((o) => ({ text: o.text, value: o.value }))
        out.push({ ...base, multi: true, includeAll: false, options, value: names, text: names })
        continue
      }
      case 'switch': {
        const on = String(ext.enabledValue ?? 'true')
        const off = String(ext.disabledValue ?? 'false')
        const current = selection?.[0] ?? saved?.value[0] ?? off
        const value = current === on ? on : off
        out.push({ ...base, multi: false, includeAll: false, options: [{ text: off, value: off }, { text: on, value: on }], value: [value], text: [value] })
        continue
      }
      default: {
        const kept = saved ?? { value: [], text: [] }
        out.push({ ...base, ...kept, options: kept.value.map((value, i) => ({ value, text: kept.text[i] ?? value })), notRun: true })
      }
    }
  }
  return out
}

/**
 * The cluster a dashboard's queries run on: its scope's, else the first cluster variable's, else the one selected. An
 * empty cluster variable is the selected cluster too, never every cluster.
 */
export function clusterOf(variables: ResolvedVariable[], ctx: Pick<VariableContext, 'scopeCluster' | 'selectedCluster'>): string {
  if (ctx.scopeCluster && ctx.scopeCluster !== '*') return ctx.scopeCluster
  return variables.find((v) => v.kind === 'cluster')?.value[0] || ctx.selectedCluster
}

/**
 * The clusters a dashboard's panels are asked of: clusterOf's one, or a `*` dashboard's cluster variable's several, at
 * most maxClusters of them (the address and a saved default do not go through the picker's limit); chosen = how many
 * the variable holds.
 */
export function clustersOf(variables: ResolvedVariable[], ctx: Pick<VariableContext, 'scopeCluster' | 'selectedCluster' | 'maxClusters'>): { ids: string[]; chosen: number } {
  const scoped = ctx.scopeCluster && ctx.scopeCluster !== '*'
  const values = scoped ? [] : [...new Set(variables.find((v) => v.kind === 'cluster')?.value.filter(Boolean) ?? [])]
  if (values.length < 2) return { ids: [clusterOf(variables, ctx)], chosen: 1 }
  return { ids: values.slice(0, ctx.maxClusters ?? MAX_CLUSTERS_PER_PANEL), chosen: values.length }
}

/**
 * The variables as the interpolation reads them. forQueries: a cluster variable writes nothing into a query — the
 * query runs on its cluster, and a matcher cluster="$cluster" then matches the series of a store with no cluster
 * label, while on a store shared by several clusters k8s-service puts the cluster's own matcher in its place.
 */
export function toScope(variables: ResolvedVariable[], forQueries = false): ScopeVariable[] {
  return variables.map((v) => ({
    name: v.name,
    kind: v.kind,
    multi: v.multi,
    includeAll: v.includeAll,
    allValue: v.allValue,
    value: v.kind === 'cluster' && forQueries ? [''] : v.value,
    text: v.text,
    options: v.options.filter((o) => o.value !== ALL).map((o) => o.value),
    ...(v.error !== undefined && v.value.length === 0 ? { unread: true } : {}),
    ...(v.error === undefined && v.required && v.value.filter((x) => x !== '').length === 0 ? { unchosen: true } : {}),
    ...(v.allowCustom ? { free: true } : {}),
    ...(v.given ? { addressValue: v.given.map(formatUrlFilter) } : {}),
  }))
}

/**
 * The variables whose All stands for a cut list: the store kept only its first values (cutAt: the options All stands for, the static ones included), All is the pick and no
 * custom all value covers the rest, so the queries name only those values. The query's meaning is not changed.
 */
export function cutAllVariables(variables: ResolvedVariable[]): Array<{ name: string; count: number }> {
  return variables
    .filter((v) => v.truncated === true && !v.allValue && v.value.includes(ALL))
    .map((v) => ({ name: v.name, count: v.cutAt ?? v.options.filter((o) => o.value !== ALL).length }))
}

// a list longer than this draws only the rows in view (each row a fixed height), so a pick of thousands of values stays a few dozen nodes
export const VIRTUAL_FROM = 150
export const ROW = 28
export const VIEW = 288
const OVER = 8

/** The rows [start, end) of a list of count rows that are drawn at a scroll position. */
export function visibleRows(count: number, top: number): { start: number; end: number } {
  return { start: Math.max(0, Math.floor(top / ROW) - OVER), end: Math.min(count, Math.ceil((top + VIEW) / ROW) + OVER) }
}

/** The row an arrow key moves to from row (down is true for ArrowDown), the list standing round on its ends. */
export function arrowTarget(row: number, down: boolean, count: number): number {
  return count <= 0 ? 0 : (row + (down ? 1 : -1) + count) % count
}

/** The scroll position that shows row at the top of the list (never past the last full view). */
export function scrollTopFor(row: number, count: number): number {
  return Math.max(0, Math.min(row * ROW, count * ROW - VIEW))
}

/** The names of the variables whose All stands for a cut list and that this panel (as the bar's usage names it) is built on: what a panel says of itself. */
export function cutAllNamesFor(variables: ResolvedVariable[], usage: Record<string, string[]> | undefined, panel: string): string[] {
  return cutAllVariables(variables).filter((c) => usage?.[c.name]?.includes(panel)).map((c) => c.name)
}

/** A multi-value pick with every one of values ticked (on) or taken off (off): All stands alone, so ticking values takes it off. */
export function tickMany(base: string[], values: string[], on: boolean): string[] {
  const rest = base.filter((x) => x !== ALL && !values.includes(x))
  return on ? [...rest, ...values] : rest
}

/** A failed read's reason: the server's own words when it wrote some, else the client's. */
export function errorText(err: unknown): string {
  const e = err as { response?: { status?: number; data?: { detail?: unknown } }; message?: string }
  const detail = e?.response?.data?.detail
  if (typeof detail === 'string' && detail.trim()) return detail.trim()
  return e?.message || String(err)
}
