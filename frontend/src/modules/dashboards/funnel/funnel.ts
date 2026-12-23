// The trace funnel: steps (service and span name, with an optional condition) and how many traces of a sample pass from
// each to the next. One TraceQL search asks for `{A} || ({A} >> {B}) || ({A} >> {B} >> {C})`, so the store checks the
// order by structure (a later step is a descendant of the one before) and every count comes from the same sample: the
// traces that hold the first step. A search has a limit, so the counts are of a sample and never a full count.

import type { FoundTrace } from '../api'
import { quote } from '../explore/builders/tempoBuilder'

export const FUNNEL_STEPS_MIN = 2
export const FUNNEL_STEPS_MAX = 5
export const FUNNEL_TRACES = 50
export const FUNNEL_SPSS = 10
export const FUNNEL_EXAMPLES = 5
export const FUNNEL_SAVED_MAX = 20
const TEXT_MAX = 200

export interface FunnelStep {
  service: string
  name: string
  // a TraceQL condition on the span, such as span.http.status_code >= 500
  filter: string
}

export type StepProblem = 'few' | 'incomplete' | 'same' | 'braces'

export const emptyStep = (): FunnelStep => ({ service: '', name: '', filter: '' })

/** Why the steps cannot be run, or null. Two steps of one service and name could not be told apart in the answer. */
export function stepProblem(steps: readonly FunnelStep[]): StepProblem | null {
  if (steps.length < FUNNEL_STEPS_MIN) return 'few'
  if (steps.some((s) => !s.service.trim() || !s.name.trim())) return 'incomplete'
  if (new Set(steps.map((s) => `${s.service.trim()}\u0000${s.name.trim()}`)).size < steps.length) return 'same'
  // braces inside a quoted value ("/cart/{id}") stay inside it
  if (steps.some((s) => /[{}]/.test(s.filter.replace(/"(?:\\.|[^"\\])*"|`[^`]*`/g, '')))) return 'braces'
  return null
}

const spanset = (s: FunnelStep): string => {
  const filter = s.filter.trim()
  return `{ resource.service.name = ${quote(s.service.trim())} && name = ${quote(s.name.trim())}${filter ? ` && (${filter})` : ''} }`
}

export function funnelQuery(steps: readonly FunnelStep[]): string {
  const sets = steps.map(spanset)
  return sets.map((_, i) => (i === 0 ? sets[0] : `(${sets.slice(0, i + 1).join(' >> ')})`)).join(' || ')
}

export interface FunnelRow {
  traces: number
  // milliseconds from the step before, of the traces that reached this one; null for the first step or with none
  medianMs: number | null
  p90Ms: number | null
  // traces that reached this step and not the next, at most FUNNEL_EXAMPLES; none for the last
  dropped: string[]
}

export interface Funnel {
  // the traces the search returned
  sample: number
  // the search returned as many as it was asked for, so there are likely more
  atLimit: boolean
  // traces with more matching spans than the answer holds: a later step of theirs may be missed
  clipped: number
  rows: FunnelRow[]
}

const at = (sorted: number[], q: number): number | null => (sorted.length === 0 ? null : sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)])

const median = (sorted: number[]): number | null => (sorted.length === 0 ? null : (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2)

/** `limit` is the number of traces the store was asked for (its cap can be under FUNNEL_TRACES). */
export function funnelOf(steps: readonly FunnelStep[], traces: readonly FoundTrace[], limit: number = FUNNEL_TRACES): Funnel {
  const gaps: number[][] = steps.map(() => [])
  const reached: number[] = steps.map(() => 0)
  const dropped: string[][] = steps.map(() => [])
  let clipped = 0
  for (const trace of traces) {
    if (trace.matched > trace.spans.length) clipped++
    let last = -Infinity
    let n = 0
    for (const step of steps) {
      const starts = trace.spans
        .filter((s) => s.name === step.name.trim() && s.attributes?.['service.name'] === step.service.trim())
        .map((s) => Date.parse(s.start))
      if (starts.length === 0) break
      // the search already holds a later step under the one before; the clocks of two nodes can still put it earlier,
      // so it counts and only its time is left out
      const after = starts.filter((t) => t >= last)
      const start = Math.min(...(after.length > 0 ? after : starts))
      if (n > 0 && start >= last) gaps[n].push(start - last)
      last = start
      reached[n]++
      n++
    }
    if (n > 0 && n < steps.length && dropped[n - 1].length < FUNNEL_EXAMPLES) dropped[n - 1].push(trace.traceId)
  }
  return {
    sample: traces.length,
    atLimit: traces.length >= limit,
    clipped,
    rows: steps.map((_, i) => {
      const sorted = [...gaps[i]].sort((a, b) => a - b)
      return { traces: reached[i], medianMs: median(sorted), p90Ms: at(sorted, 0.9), dropped: dropped[i] }
    }),
  }
}

// Saved funnels live in this browser (localStorage), per cluster, and are never sent anywhere.
const KEY = 'kubeast.dashboards.traceFunnels'

export interface SavedFunnel {
  cluster: string
  name: string
  steps: FunnelStep[]
}

export interface KV {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const text = (v: unknown): string => (typeof v === 'string' ? v.slice(0, TEXT_MAX) : '')

function clean(p: unknown): SavedFunnel | null {
  if (!p || typeof p !== 'object') return null
  const r = p as Record<string, unknown>
  if (!text(r.name) || !text(r.cluster) || !Array.isArray(r.steps)) return null
  const steps = r.steps.slice(0, FUNNEL_STEPS_MAX).map((s) => {
    const o = (s ?? {}) as Record<string, unknown>
    return { service: text(o.service), name: text(o.name), filter: text(o.filter) }
  })
  return { cluster: text(r.cluster), name: text(r.name), steps }
}

function readAll(store: KV): SavedFunnel[] {
  try {
    const list: unknown = JSON.parse(store.getItem(KEY) ?? '[]')
    return Array.isArray(list) ? list.map(clean).filter((f): f is SavedFunnel => f !== null) : []
  } catch {
    return []
  }
}

export const savedFunnels = (store: KV, cluster: string): SavedFunnel[] => readAll(store).filter((f) => f.cluster === cluster)

/** Keeps the steps under a name, replacing one of that name; false for a blank name, a full list or a store that refuses. */
export function saveFunnel(store: KV, cluster: string, name: string, steps: readonly FunnelStep[]): boolean {
  const entry = clean({ cluster, name: name.trim(), steps })
  if (!entry) return false
  const rest = readAll(store).filter((f) => !(f.cluster === cluster && f.name === entry.name))
  if (rest.filter((f) => f.cluster === cluster).length >= FUNNEL_SAVED_MAX) return false
  try {
    store.setItem(KEY, JSON.stringify([...rest, entry]))
    return true
  } catch {
    return false
  }
}

export function deleteFunnel(store: KV, cluster: string, name: string): void {
  try {
    store.setItem(KEY, JSON.stringify(readAll(store).filter((f) => !(f.cluster === cluster && f.name === name))))
  } catch {
    // the list stays as it was
  }
}
