// What the builder reads from the store: metric names with their type and help, a metric's label names, a label's
// values. The same scoped routes and the same cache keys as Explore's suggestions (explore/source.ts), so a list Explore
// has just read is not read again, and each is kept a minute by the caller's `read` (the query client's fetchQuery).
// Nothing is sent but names the person picked, each checked against Prometheus's name rules; the one thing sent as a
// selector is the metric with the `=` filters already chosen, written by selectorText with its values quoted.

import type { TFunction } from 'i18next'
import { dropsHeldOnRefusal } from '@/services/refusedDown'
import { queryApi, type MetricInfo } from '../../api'
import { dashboardQueries } from '../../queries'
import { LABEL_NAME, METRIC_NAME, seriesSelector } from '../../explore/completion'
import { METRIC_NAMES_MAX, type CachedRead } from '../../explore/source'
import type { LabelFilter } from './model'
import { selectorText } from './promql'

export const BUILDER_CACHE_MS = 60_000
// What one panel's builder may read from the store before it answers from what it has: the budget of the editor's
// "a new panel reads at most 20 times" (S2). Names already read cost none.
export const BUILDER_READ_BUDGET = 20
// and what the AI help may read for one screen, counted apart from the person's
export const AI_READ_BUDGET = 20

export interface NamesAnswer {
  items: string[]
  truncated: boolean
  // why the store's names could not be read; the answer is then what was known
  failed?: string
  // what the store warned about the read: the list may miss names
  warnings?: string[]
}

export interface MetricsAnswer {
  items: MetricInfo[]
  truncated: boolean
  failed?: string
  warnings?: string[]
  // the cluster has no metric store
  missing?: boolean
  // the namespaces the names were read in, for a person who reads only those
  namespaces?: string[]
  // of a read that put namespaces first: how many of the first items are theirs
  inside?: number
}

/** The line under a list of names: the store's warnings first, else that the list was cut or the budget is spent. */
export function listNote(t: TFunction, answer: NamesAnswer | MetricsAnswer, cut = 'dashboards.builder.cut'): string | undefined {
  if (answer.warnings?.length) return t('dashboards.panel.storeWarnings', { warnings: answer.warnings.join('; ') })
  if (answer.truncated) return t(cut)
  return answer.failed === 'budget' ? t('dashboards.builder.budget') : undefined
}

/** What one instant read of a step's query came to: how many series, and the first one's value. */
export interface PreviewAnswer {
  series: number
  sample?: number | null
  failed?: string
}

type Api = Pick<typeof queryApi, 'metrics' | 'labels'> & Partial<Pick<typeof queryApi, 'instant'>>

export interface BuilderSourceOptions {
  cluster: string
  read: CachedRead
  since?: string
  maxReads?: number
  api?: Api
  // the registered name of the metrics store the names are read from (unset = the cluster's default store; a name sits last in each key)
  store?: string
}

export interface BuilderSource {
  // the cluster and store the names are read from, for a read kept on screen to be asked again when either changes
  at?: string
  // `first` (also empty) has a cut list take a few of each first word, the names of these namespaces first
  metrics(search: string, first?: string[]): Promise<MetricsAnswer>
  // of one metric or of several; of every series when none is given
  labelNames(metric: string | readonly string[]): Promise<NamesAnswer>
  labelValues(label: string, metric: string, others?: LabelFilter[]): Promise<NamesAnswer>
  /** One instant read of a query, only when asked for (the explain view's step button); it counts against the read budget. */
  preview?(query: string): Promise<PreviewAnswer>
  /** Reads that went to the store (not those a kept answer served). */
  reads(): number
  /** The same store for the AI help's reads: one more source per builder source, with a budget of its own, so they take none of the person's. */
  forAI?(): BuilderSource
}

const FIRSTS_KEPT = 60

class OverBudget extends Error {}

function reason(err: unknown): string {
  if (err instanceof OverBudget) return 'budget'
  const e = err as { response?: { data?: { detail?: unknown } }; message?: string }
  const detail = e?.response?.data?.detail
  return typeof detail === 'string' && detail.trim() ? detail.trim() : e?.message || String(err)
}

const nameOf = (m: MetricInfo | string): MetricInfo => (typeof m === 'string' ? { name: m } : m)

export function builderSource({ cluster, read, since = '1h', maxReads = BUILDER_READ_BUDGET, api = queryApi, store }: BuilderSourceOptions): BuilderSource {
  let count = 0
  const named = store ? [store] : []
  // one metric list per word, so a longer word is cut from a shorter word's whole answer
  const known = new Map<string, { items: MetricInfo[]; truncated: boolean; warnings?: string[]; missing?: true; namespaces?: string[] }>()

  const counted = <T>(key: unknown[], run: () => Promise<T>): Promise<T> =>
    read(key, () => {
      if (count >= maxReads) return Promise.reject(new OverBudget())
      count += 1
      return dashboardQueries.run(run)
    })

  // the answered reads with namespaces put first, so a press of the same question spends none of the reads
  const firsts = new Map<string, MetricsAnswer>()
  // of them, those without the namespaces' names (their read ran out of time): read from the store once more
  const unordered = new WeakSet<MetricsAnswer>()

  async function metricsFirst(pattern: string, first: string[]): Promise<MetricsAnswer> {
    // a whole list already read is in no need of another order
    const whole = first.length === 0 ? known.get(pattern) : undefined
    if (whole && !whole.truncated && !whole.warnings) return whole
    const key = `${first.join(',')}\n${pattern}`
    const before = firsts.get(key)
    if (before && !unordered.has(before)) return before
    // a kept read may answer in the store's place: that is not the one more read
    let again = false
    try {
      const answer = await counted(['dashboards', 'explore', 'metrics', cluster, 'first', first.join(','), pattern, ...named], () => {
        if (before) {
          again = true
          unordered.delete(before)
        }
        return api.metrics(cluster, pattern, undefined, METRIC_NAMES_MAX, store, first)
      })
      const got: MetricsAnswer = {
        items: answer.available === false ? [] : (answer.metrics ?? []).map(nameOf), truncated: !!answer.truncated, warnings: answer.warnings,
        missing: answer.available === false ? true : undefined, namespaces: answer.namespaces, inside: answer.namespace_names ?? 0,
      }
      if (!again && first.length > 0 && !got.missing && answer.namespace_names === undefined) unordered.add(got)
      // the oldest goes first once it holds this many
      if (firsts.size >= FIRSTS_KEPT) firsts.delete(firsts.keys().next().value!)
      firsts.set(key, got)
      return got
    } catch (err) {
      if (before && err instanceof OverBudget) return before
      // what is held stays the answer, with why the read again failed; a refusal takes it down
      const held = before && dropsHeldOnRefusal(err, before)
      if (held) return { ...held, failed: reason(err) }
      firsts.delete(key)
      return { items: [], truncated: false, failed: reason(err) }
    }
  }

  async function metrics(search: string, first?: string[]): Promise<MetricsAnswer> {
    const pattern = search.trim().toLowerCase()
    if (pattern && !/^[a-z0-9_:]+$/.test(pattern)) return { items: [], truncated: false }
    if (first) return metricsFirst(pattern, first)
    for (let k = pattern.length; k >= 0; k--) {
      const prior = known.get(pattern.slice(0, k))
      if (prior && ((!prior.truncated && !prior.warnings) || k === pattern.length)) {
        return { items: prior.items.filter((m) => m.name.toLowerCase().includes(pattern)), truncated: prior.truncated && k === pattern.length, warnings: prior.warnings, missing: prior.missing, namespaces: prior.namespaces }
      }
    }
    try {
      const answer = await counted(['dashboards', 'explore', 'metrics', cluster, pattern, ...named], () => api.metrics(cluster, pattern, undefined, METRIC_NAMES_MAX, store))
      const items = answer.available === false ? [] : (answer.metrics ?? []).map(nameOf)
      const truncated = !!answer.truncated
      const missing = answer.available === false ? (true as const) : undefined
      const namespaces = answer.namespaces
      known.set(pattern, { items, truncated, warnings: answer.warnings, missing, namespaces })
      return { items, truncated, warnings: answer.warnings, missing, namespaces }
    } catch (err) {
      return { items: [], truncated: false, failed: reason(err) }
    }
  }

  async function labelNames(metric: string | readonly string[]): Promise<NamesAnswer> {
    const selector = seriesSelector(metric)
    try {
      const answer = await counted(['dashboards', 'explore', 'labels', cluster, selector ?? '', `${since}`, ...named], () => api.labels(cluster, { selector, since, source: store }))
      return { items: (answer.names ?? []).filter((n) => n !== '__name__'), truncated: !!answer.truncated, warnings: answer.warnings }
    } catch (err) {
      return { items: [], truncated: false, failed: reason(err) }
    }
  }

  async function labelValues(label: string, metric: string, others: LabelFilter[] = []): Promise<NamesAnswer> {
    if (!LABEL_NAME.test(label)) return { items: [], truncated: false }
    const narrowing = others.filter((f) => f.op === '=' && f.value !== '' && f.label !== label && LABEL_NAME.test(f.label))
    // a name with dots cannot stand before the braces: it is matched as __name__
    const plain = METRIC_NAME.test(metric)
    const selector = seriesSelector(metric) ? selectorText({ metric: plain ? metric : '', labels: plain ? narrowing : [{ label: '__name__', op: '=', value: metric }, ...narrowing], operations: [] }) : undefined
    try {
      const answer = await counted(['dashboards', 'explore', 'labelValues', cluster, label, selector ?? '', since, ...named], () => api.labels(cluster, { label, selector, since, source: store }))
      return { items: answer.values ?? [], truncated: !!answer.truncated, warnings: answer.warnings }
    } catch (err) {
      return { items: [], truncated: false, failed: reason(err) }
    }
  }

  async function preview(query: string): Promise<PreviewAnswer> {
    const instant = api.instant
    if (!instant) return { series: 0, failed: 'unavailable' }
    if (count >= maxReads) return { series: 0, failed: 'budget' }
    count += 1
    try {
      const answer = await dashboardQueries.run(() => instant(cluster, query, Math.floor(Date.now() / 1000), undefined, undefined, store))
      const results = answer.available === false ? [] : (answer.results ?? [])
      return { series: results.length, sample: results[0]?.value }
    } catch (err) {
      return { series: 0, failed: reason(err) }
    }
  }

  let ai: BuilderSource | undefined
  const forAI = () => (ai ??= builderSource({ cluster, read, since, maxReads: AI_READ_BUDGET, api, store }))

  return { at: `${cluster} ${store ?? ''}`, metrics, labelNames, labelValues, preview, reads: () => count, forAI }
}

/** A kept read for the builder: the query client's fetchQuery, a minute. */
export function cachedRead(client: { fetchQuery: (o: { queryKey: unknown[]; queryFn: () => Promise<unknown>; staleTime: number }) => Promise<unknown> }): CachedRead {
  return <T,>(key: unknown[], run: () => Promise<T>) => client.fetchQuery({ queryKey: key, queryFn: run, staleTime: BUILDER_CACHE_MS }) as Promise<T>
}
